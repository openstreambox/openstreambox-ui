import { mock } from "bun:test";
import assert from "node:assert/strict";
import {
	chmodSync,
	mkdtempSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type WebSocket from "ws";
import type { IpInterface } from "../../modules/network/interface-discovery.ts";

/* From the output of "ip addr" to the addresses that srtla_send gets.
   With --ipv6, the sender supports IPv6. */
const ipv6 = process.argv.includes("--ipv6");

mock.module("../../modules/setup.ts", () => ({
	setup: ipv6 ? { srtla_ipv6: true } : {},
}));
mock.module("../../helpers/logger.ts", () => ({
	logger: { error: console.error, info: () => {} },
}));
mock.module("../../modules/ui/notifications.ts", () => ({
	notificationBroadcast: () => {},
	notificationRemove: () => {},
	notificationSend: () => {},
}));
mock.module("../../modules/ui/websocket-server.ts", () => ({
	broadcastMsg: () => {},
	buildMsg: () => "",
}));
mock.module("../../modules/wifi/wifi-device-list.ts", () => ({
	wifiDeviceListAdd: () => {},
	wifiDeviceListStartUpdate: () => {},
	wifiDeviceListEndUpdate: () => false,
}));
mock.module("../../modules/wifi/wifi-interfaces.ts", () => ({
	wifiUpdateDevices: () => {},
}));

const directory = mkdtempSync(join(tmpdir(), "belaui-ip-"));
const output = join(directory, "addr.json");
writeFileSync(
	join(directory, "ip"),
	`#!/bin/sh\n[ "$*" = "-j -s addr" ] && cat "${output}"\n`,
);
chmodSync(join(directory, "ip"), 0o755);
process.env.PATH = `${directory}:${process.env.PATH}`;

function link(ifindex: number, ifname: string, ...addresses: string[]) {
	return {
		ifindex,
		ifname,
		flags: ["UP", "LOWER_UP"],
		addr_info: addresses.map((local) => ({
			family: local.includes(":") ? ("inet6" as const) : ("inet" as const),
			local,
			prefixlen: local.includes(":") ? 64 : 24,
			scope: "global",
		})),
	};
}

const {
	getNetworkInterfaces,
	handleNetif,
	initNetworkInterfaceMonitoring,
	netIfBuildMsg,
	onNetworkInterfacesChange,
} = await import("../../modules/network/network-interfaces.ts");
const { selectSrtlaAddresses } = await import(
	"../../modules/network/interface-addresses.ts"
);

/** Let the next poll see these links and wait until it took them over. */
async function discover(links: IpInterface[], start = false) {
	const { promise, resolve } = Promise.withResolvers<void>();
	const unsubscribe = onNetworkInterfacesChange(resolve);
	writeFileSync(`${output}.new`, JSON.stringify(links));
	renameSync(`${output}.new`, output);
	if (start) initNetworkInterfaceMonitoring();
	await promise;
	unsubscribe();
}
/** The sources for a receiver with an A record, and an AAAA record or not. */
const sources = (receiverHasIpv6 = true) =>
	selectSrtlaAddresses(getNetworkInterfaces(), undefined, receiverHasIpv6);
const ifIpv6 = (...addresses: string[]) => (ipv6 ? addresses : []);
const conn = { send: () => {} } as unknown as WebSocket;

try {
	const eth0 = link(2, "eth0", "198.51.100.2", "2001:db8:2::2");
	const wwan0 = link(7, "wwan0", "2001:db8:7::2");

	// Without the setting, an address that the sender cannot use is nowhere
	await discover([eth0, wwan0], true);
	assert.deepEqual(sources(), ["198.51.100.2", ...ifIpv6("2001:db8:7::2")]);
	assert.deepEqual(
		selectSrtlaAddresses(getNetworkInterfaces(), "2001:db8:2::9"),
		ifIpv6("2001:db8:2::2"),
	);
	assert.deepEqual([netIfBuildMsg().wwan0?.ipv6], [ifIpv6("2001:db8:7::2")[0]]);

	// Two modems report the same IPv4 address, so neither can be used
	const wwan1 = link(8, "wwan1", "192.0.2.2");
	await discover([link(7, "wwan0", "192.0.2.2", "2001:db8:7::2"), wwan1]);
	assert.deepEqual(sources(), []);

	// The first one keeps only its IPv6 address and can be switched on again,
	// also by a client that only knows the field for the IPv4 address
	await discover([wwan0, wwan1]);
	assert.equal(getNetworkInterfaces().wwan0?.error, 0);
	handleNetif(conn, { name: "wwan0", ip: "", enabled: true });
	assert.deepEqual(sources(), ifIpv6("2001:db8:7::2"));

	// clat7 translates IPv4 over interface 7, so both are one modem. Its address
	// is the one to use unless the sender can use the modem's own
	const clat7 = link(9, "clat7", "192.0.0.2");
	const modem = ipv6 ? "2001:db8:7::2" : "192.0.0.2";
	await discover([eth0, wwan0, clat7]);
	assert.deepEqual(sources(), ["198.51.100.2", modem]);
	assert.deepEqual(sources(false), ["198.51.100.2", "192.0.0.2"]);

	// Switching the modem off also takes its translated address away
	handleNetif(conn, { name: "wwan0", ip: "", enabled: false });
	assert.deepEqual(sources(), ["198.51.100.2"]);
	assert.deepEqual(sources(false), ["198.51.100.2"]);
	handleNetif(conn, { name: "wwan0", ip: "", enabled: true });

	// Without another link, what carries the stream has to stay on
	await discover([wwan0, clat7]);
	handleNetif(conn, { name: "wwan0", ip: "", enabled: false });
	handleNetif(conn, { name: "clat7", ip: "192.0.0.2", enabled: false });
	assert.deepEqual(sources(), [modem]);
	assert.equal(getNetworkInterfaces().wwan0?.enabled, true);
	assert.equal(getNetworkInterfaces().clat7?.enabled, !ipv6);
	console.log("interface discovery checks passed");
} finally {
	rmSync(directory, { recursive: true });
}
process.exit(0);
