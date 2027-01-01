import { beforeEach, expect, mock, test } from "bun:test";

const IPV4 = "192.0.2.80";

type Interface = { ip?: string; enabled: boolean; error: number };

let now = 0;
let interfaces: Record<string, Interface> = {};
/** What each source address reaches; "default" is the system's own choice. */
let working: Record<string, string[]> = {};
let queries: Array<string | undefined> = [];
let validations = 0;
let probes: string[] = [];
let routes: string[] = [];
let tables: Record<string, string> = {};
/** What "ip route get" prints for each source address. */
let paths: Record<string, string> = {};
let warnings: string[] = [];

const time = await import("../helpers/time.ts");
mock.module("../helpers/time.ts", () => ({ ...time, getms: () => now }));
mock.module("../helpers/logger.ts", () => ({
	logger: { debug() {}, error() {}, info() {}, warn() {} },
}));
const exec = await import("../helpers/exec.ts");
mock.module("../helpers/exec.ts", () => ({
	...exec,
	execP: async (command: string) => {
		const [, , action, ...rest] = command.trim().split(" ");
		const known = (output: string | undefined) => {
			if (output === undefined) throw new Error(`failed: ${command}`);
			return { stdout: output };
		};
		if (action === "show") return known(tables[rest[1] ?? ""]);
		if (action === "get") return known(paths[rest[2] ?? ""]);
		if (action === "add") {
			if (!rest.length) throw new Error("incomplete command");
			routes.push(rest.join(" "));
		} else if (!routes.pop()) throw new Error("no such route");
		return { stdout: "" };
	},
}));
mock.module("../modules/ui/notifications.ts", () => ({
	notificationBroadcast: (name: string) => warnings.push(name),
	notificationRemove: (name: string) => {
		warnings = warnings.filter((warning) => warning !== name);
	},
}));
mock.module("../modules/network/dns.ts", () => ({
	dnsCacheResolve: async (_name: string, type?: string) => {
		queries.push(type);
		return { addrs: [IPV4], fromCache: false };
	},
	dnsCacheValidate: () => validations++,
}));
const internet = await import("../modules/network/internet.ts");
/** Checked by name, the system may use IPv6. */
const BY_NAME = internet.CONNECTIVITY_CHECK_DOMAIN;
mock.module("../modules/network/internet.ts", () => ({
	...internet,
	checkConnectivity: async (remote: string, local = "default") => {
		probes.push(`${local} > ${remote}`);
		return working[local]?.includes(remote) ?? false;
	},
}));
mock.module("../modules/network/network-interfaces.ts", () => ({
	getNetworkInterfaces: () => interfaces,
	netIfGetErrorMsg: (i: Interface) => (i.error ? "error" : undefined),
}));

const { queueUpdateGw, UPDATE_GW_INT, updateGwWrapper } = await import(
	"../modules/network/gateways.ts"
);

const lan = { ip: "192.0.2.10", enabled: true, error: 0 };
const usb = { ip: "198.51.100.20", enabled: true, error: 0 };
const ipv6Modem = { enabled: true, error: 0 };

/** Run the check once, or not at all when none is due. */
async function check() {
	queries = [];
	validations = 0;
	probes = [];
	now += UPDATE_GW_INT;
	await updateGwWrapper();
}

beforeEach(async () => {
	// Let a check succeed, which ends any retry of the previous test.
	working = { default: [IPV4] };
	now += UPDATE_GW_INT;
	queueUpdateGw();
	await Bun.sleep(0);
	warnings = [];
	routes = ["default via 192.0.2.1 dev eth0"];
	tables = {
		eth0: "default via 192.0.2.1 dev eth0 \n",
		usb0: "default via 198.51.100.1 dev usb0 \n",
		wwan0: "",
	};
	paths = {};
	// The next one is due, but too early to run before check().
	queueUpdateGw();
});

test("a box with IPv4 is checked over IPv4", async () => {
	interfaces = { wwan0: ipv6Modem, eth0: lan };
	await check();
	expect(queries).toEqual(["a"]);
	expect(probes).toEqual([`default > ${IPV4}`]);
	expect(validations).toBe(1);
	expect(warnings).toEqual([]);
});

for (const [beside, more] of [
	["alone", {}],
	["beside an IPv4 link without Internet access", { eth0: lan }],
] as const) {
	test(`an IPv6-only modem counts as Internet access ${beside}`, async () => {
		interfaces = { wwan0: ipv6Modem, ...more };
		working = { default: [BY_NAME] };
		await check();
		expect(probes.slice(0, 2)).toEqual([
			`default > ${IPV4}`,
			`default > ${BY_NAME}`,
		]);
		// No IPv4 address was reached, so none is worth keeping in the DNS cache
		expect(validations).toBe(0);
		expect(warnings).toEqual([]);
		expect(routes).toEqual(["default via 192.0.2.1 dev eth0"]);

		await check();
		expect(probes).toEqual([]);
	});
}

test("the IPv4 default route is repaired even while IPv6 works", async () => {
	interfaces = { wwan0: ipv6Modem, eth0: lan, usb0: usb };
	working = { default: [BY_NAME], [usb.ip]: [IPV4] };
	await check();
	expect(routes).toEqual(["default via 198.51.100.1 dev usb0"]);
	expect(warnings).toEqual([]);
});

test("the default route moves to the interface that works", async () => {
	interfaces = { eth0: lan, usb0: usb };
	working = { [usb.ip]: [IPV4] };
	await check();
	expect(probes).toEqual([
		`default > ${IPV4}`,
		`${lan.ip} > ${IPV4}`,
		`${usb.ip} > ${IPV4}`,
	]);
	expect(routes).toEqual(["default via 198.51.100.1 dev usb0"]);
	expect(warnings).toEqual([]);
});

test("an interface without IPv4 is not probed in place of another", async () => {
	interfaces = { wwan0: ipv6Modem, eth0: lan };
	working = {};
	await check();
	expect(probes).toEqual([
		`default > ${IPV4}`,
		`default > ${BY_NAME}`,
		`${lan.ip} > ${IPV4}`,
	]);
	expect(routes).toEqual(["default via 192.0.2.1 dev eth0"]);
	expect(warnings).toEqual(["no_internet"]);

	// Nothing worked, so the next round checks again.
	working = { default: [BY_NAME] };
	await check();
	expect(warnings).toEqual([]);
});

test("a link without a table of its own gets the route its check used", async () => {
	// For example the link of an IPv4 translator beside an IPv6-only modem
	const translated = { ip: "10.254.0.2", enabled: true, error: 0 };
	interfaces = { eth0: lan, wwan0: ipv6Modem, clat2: translated };
	working = { [translated.ip]: [IPV4] };
	paths[translated.ip] =
		`${IPV4} from 10.254.0.2 dev clat2 table 46002 uid 0 \n    cache \n`;
	await check();
	expect(routes).toEqual(["default dev clat2"]);

	queueUpdateGw();
	interfaces = { eth0: lan, usb0: usb };
	working = { [usb.ip]: [IPV4] };
	tables.usb0 = "";
	paths[usb.ip] =
		`${IPV4} from 198.51.100.20 via 198.51.100.1 dev usb0 uid 0 \n    cache \n`;
	await check();
	expect(routes).toEqual(["default via 198.51.100.1 dev usb0"]);
});

test("without any route to replace it, the default route stays", async () => {
	interfaces = { eth0: lan, usb0: usb };
	working = { [usb.ip]: [IPV4] };
	tables.usb0 = "";
	await check();
	expect(routes).toEqual(["default via 192.0.2.1 dev eth0"]);
});
