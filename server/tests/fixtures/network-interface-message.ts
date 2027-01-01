import { mock } from "bun:test";
import assert from "node:assert/strict";
import type WebSocket from "ws";
import type { NetworkInterface } from "../../modules/network/interface-state.ts";

mock.module("../../helpers/logger.ts", () => ({
	logger: { error: () => {}, info: () => {} },
}));
mock.module("../../modules/setup.ts", () => ({ setup: {} }));
const notifications: string[] = [];
mock.module("../../modules/ui/notifications.ts", () => ({
	notificationBroadcast: () => {},
	notificationRemove: () => {},
	notificationSend: (_conn: unknown, name: string) => notifications.push(name),
}));
mock.module("../../modules/ui/websocket-server.ts", () => ({
	broadcastMsg: () => {},
	buildMsg: (_type: string, data: unknown) => JSON.stringify({ netif: data }),
}));
mock.module("../../modules/wifi/wifi-device-list.ts", () => ({
	wifiDeviceListAdd: () => {},
	wifiDeviceListStartUpdate: () => {},
	wifiDeviceListEndUpdate: () => false,
}));
mock.module("../../modules/wifi/wifi-interfaces.ts", () => ({
	wifiUpdateDevices: () => {},
}));

const { getNetworkInterfaces, netIfBuildMsg, handleNetif, NETIF_ERR_DUPIPV4 } =
	await import("../../modules/network/network-interfaces.ts");
const interfaces = getNetworkInterfaces();
const names = ["__proto__", "constructor", "toString", "cell0"];
for (const [index, name] of names.entries()) {
	Object.defineProperty(interfaces, name, {
		value: {
			ip: `192.0.2.${index + 1}`,
			tp: 100,
			txb: 1000,
			enabled: true,
			error: 0,
		},
		enumerable: true,
		configurable: true,
	});
}

const response = netIfBuildMsg();
const decoded = JSON.parse(JSON.stringify(response));
for (const name of names) {
	assert(Object.hasOwn(response, name), `Missing response entry ${name}`);
	assert(Object.hasOwn(decoded, name), `Missing JSON entry ${name}`);
	assert.deepEqual(decoded[name], {
		ip: interfaces[name]?.ip,
		tp: 100,
		enabled: true,
	});
}
assert.equal(Object.getPrototypeOf(response), null);

const replies: Array<{ netif: ReturnType<typeof netIfBuildMsg> }> = [];
const conn = {
	send: (payload: string) => replies.push(JSON.parse(payload)),
} as unknown as WebSocket;
for (const name of names.slice(0, 3)) {
	const ip = interfaces[name]?.ip;
	assert(ip);
	for (const enabled of [false, true]) {
		handleNetif(conn, { name, ip, enabled });
		const reply = replies.at(-1);
		assert(reply);
		assert(Object.hasOwn(reply.netif, name));
		assert.equal(reply.netif[name]?.enabled, enabled);
		assert.equal(interfaces[name]?.enabled, enabled);
	}
}
assert.equal(replies.length, 6);
const ordinary = interfaces.cell0;
assert(ordinary);
ordinary.error = NETIF_ERR_DUPIPV4;
ordinary.enabled = false;
const errorResponse = JSON.parse(JSON.stringify(netIfBuildMsg()));
assert.equal(errorResponse.cell0.error, "duplicate IPv4 addr");
assert.equal(errorResponse.cell0.enabled, false);
Object.assign(ordinary, {
	ip: undefined,
	ipv6: "2001:db8::2",
	tp: 0,
	txb: 0,
	enabled: true,
	error: 0,
});
assert.equal(netIfBuildMsg().cell0?.ipv6, "2001:db8::2");
handleNetif(conn, { name: "cell0", ip: "2001:db8::2", enabled: false });
assert.equal(interfaces.cell0?.enabled, false);
handleNetif(conn, { name: "cell0", ip: "2001:db8::3", enabled: true });
assert.equal(interfaces.cell0?.enabled, false);

// A link without an address cannot carry the stream
for (const name of names) delete interfaces[name];
const lan = { ip: "192.0.2.10", tp: 0, txb: 0, enabled: true, error: 0 };
const ipv6Modem: NetworkInterface = { tp: 0, txb: 0, enabled: true, error: 0 };
Object.assign(interfaces, { eth0: lan, wwan0: ipv6Modem });
assert.deepEqual(notifications, []);
handleNetif(conn, { name: "eth0", ip: lan.ip, enabled: false });
assert.equal(lan.enabled, true);
assert.deepEqual(notifications, ["netif_disable_all"]);

// The page sends an empty address for it, other clients may send none
for (const address of [{ ip: "" }, {}]) {
	for (const enabled of [false, true]) {
		handleNetif(conn, { name: "wwan0", ...address, enabled });
		assert.equal(ipv6Modem.enabled, enabled);
	}
}
handleNetif(conn, { name: "wwan0", ip: lan.ip, enabled: false });
handleNetif(conn, { name: "eth0", ip: "", enabled: false });
assert.equal(ipv6Modem.enabled, true);
assert.equal(lan.enabled, true);
assert.deepEqual(notifications, ["netif_disable_all"]);

// With an IPv6 address it can, and then it is the one to keep
ipv6Modem.ipv6 = "2001:db8::10";
handleNetif(conn, { name: "eth0", ip: lan.ip, enabled: false });
assert.equal(lan.enabled, false);
handleNetif(conn, { name: "wwan0", ip: ipv6Modem.ipv6, enabled: false });
assert.equal(ipv6Modem.enabled, true);
assert.equal(notifications.length, 2);
console.log("network response and toggle checks passed");
