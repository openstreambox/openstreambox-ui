import { beforeEach, expect, mock, test } from "bun:test";
import { EventEmitter } from "node:events";

/* The connection to the remote service when only a cached address is left. */

const ws = await import("ws");
const connections: Array<{ url: string; options?: unknown }> = [];
class FakeSocket extends EventEmitter {
	constructor(url: URL, options?: unknown) {
		super();
		connections.push({ url: url.href, options });
	}
	send() {}
	terminate() {}
}
mock.module("ws", () => ({ ...ws, default: FakeSocket }));

let answer = { addrs: [""], fromCache: false };
mock.module("../modules/network/dns.ts", () => ({
	dnsCacheResolve: async () => answer,
	dnsCacheValidate() {},
}));
mock.module("../modules/network/gateways.ts", () => ({ queueUpdateGw() {} }));

const { setup } = await import("../modules/setup.ts");
setup.remote_endpoint_host = "remote.example";
setup.remote_endpoint_path = "/ws/remote";
setup.remote_endpoint_secure = true;
const interfaces = await import("../modules/network/network-interfaces.ts");
let uplink: { ip?: string; ipv6?: string } = {};
mock.module("../modules/network/network-interfaces.ts", () => ({
	...interfaces,
	getNetworkInterfaces: () => ({
		wwan0: { ...uplink, enabled: true, error: 0 },
	}),
}));
const { getConfig } = await import("../modules/config.ts");
const { initRemote } = await import("../modules/remote/remote.ts");

beforeEach(() => {
	connections.length = 0;
	getConfig().remote_key = "synthetic";
});

test("with working DNS the connection is made by name", async () => {
	answer = { addrs: ["192.0.2.5"], fromCache: false };
	await initRemote();
	expect(connections[0]?.url).toBe("wss://remote.example/ws/remote");
});

for (const [address, url, source] of [
	["192.0.2.5", "wss://192.0.2.5/ws/remote", { ip: "192.0.2.10" }],
	["2001:db8::5", "wss://[2001:db8::5]/ws/remote", { ipv6: "2001:db8:1::10" }],
] as const) {
	test(`the cached address ${address} is used under the service's name`, async () => {
		answer = { addrs: [address], fromCache: true };
		uplink = source;
		await initRemote();
		expect(connections).toEqual([
			{
				url,
				options: {
					servername: "remote.example",
					headers: { Host: "remote.example" },
				},
			},
		]);
	});
}
