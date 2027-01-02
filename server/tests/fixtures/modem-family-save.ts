import { mock } from "bun:test";
import assert from "node:assert/strict";
import type WebSocket from "ws";

const written: Array<Record<string, string>> = [];
let saved = () => {};
mock.module("../../helpers/logger.ts", () => ({
	logger: { debug() {}, warn() {}, error() {}, info() {} },
}));
const networkManager = await import("../../modules/network/network-manager.ts");
mock.module("../../modules/network/network-manager.ts", () => ({
	...networkManager,
	nmConnSetFields: async (_uuid: string, fields: Record<string, string>) => {
		written.push({ ...fields });
		return true;
	},
	nmConnGetFields: async () => [""],
}));
const sockets = await import("../../modules/ui/websocket-server.ts");
mock.module("../../modules/ui/websocket-server.ts", () => ({
	...sockets,
	broadcastMsg: () => saved(),
}));
const { modemIpFields } = await import("../../modules/modems/ip-family.ts");
const { handleModems } = await import("../../modules/modems/modems.ts");
const { getModem, setModem } = await import(
	"../../modules/modems/modems-state.ts"
);

for (const family of ["ipv4", "ipv4v6", "ipv6"] as const) {
	setModem(0, {
		ifname: "wwan0",
		name: "synthetic",
		sim_network: "synthetic",
		network_type: {
			supported: { "4g": { allowed: "4g", preferred: "none" } },
			active: "4g",
		},
		config: {
			conn: "synthetic",
			ip_family: family,
			autoconfig: false,
			apn: "internet",
			username: "",
			password: "",
			roaming: false,
			network: "",
		},
	});
	const { promise, resolve } = Promise.withResolvers<void>();
	saved = resolve;
	// A client that does not know the setting turns on roaming.
	handleModems({} as WebSocket, {
		config: {
			device: 0,
			roaming: true,
			autoconfig: false,
			apn: "internet",
			username: "",
			password: "",
			network: "",
			network_type: "4g",
		},
	});
	await promise;
	assert.equal(getModem(0)?.config?.roaming, true);
	assert.equal(getModem(0)?.config?.ip_family, family);
	const fields = written.pop();
	for (const [key, value] of Object.entries(modemIpFields(family)))
		assert.equal(fields?.[key], value);
}
console.log("modem save checks passed");
