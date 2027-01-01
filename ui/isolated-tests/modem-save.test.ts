import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseHTML } from "linkedom";
import type WebSocket from "ws";
import type { Modem } from "../../server/modules/modems/modems-state.ts";

/*
  Saves modem settings the way a user does: the server's own status message
  renders the card, Save sends the card's message, and the server's handler
  turns it into nmcli calls. Only nmcli itself is a stand-in.
*/

const page =
	'<html><head></head><body><div id="modemManager"></div></body></html>';
const { window } = parseHTML(page);
// What jQuery expects from a browser and linkedom does not have.
const location = new URL("http://localhost/");
Object.assign(window, { location });
Object.assign(window.document, {
	location,
	implementation: { createHTMLDocument: () => parseHTML(page).document },
});
Object.assign(globalThis, { window, document: window.document });
// A list shows its first usable option until another one is chosen.
const prototypeOf = (tag: string) =>
	Object.getPrototypeOf(window.document.createElement(tag));
Object.defineProperties(prototypeOf("select"), {
	type: { get: () => "select-one" },
	selectedIndex: {
		get(this: HTMLSelectElement) {
			const options = [...this.options];
			const chosen = options.findIndex((o) => o.hasAttribute("selected"));
			return chosen >= 0 ? chosen : options.findIndex((o) => !o.disabled);
		},
	},
	value: {
		get(this: HTMLSelectElement) {
			return this.options[this.selectedIndex]?.value ?? "";
		},
	},
});
Object.defineProperty(prototypeOf("option"), "selected", {
	get(this: HTMLOptionElement) {
		const list = this.parentElement as HTMLSelectElement | null;
		return list?.options[list.selectedIndex] === this;
	},
	set(this: HTMLOptionElement, selected: boolean) {
		if (selected) $(this).siblings().removeAttr("selected");
		this.toggleAttribute("selected", selected);
	},
});
const { default: $ } = await import("jquery");
Object.assign(globalThis, { $, jQuery: $ });

const sent: string[] = [];
mock.module("../src/modules/ui/websocket.ts", () => ({
	ws: { send: (message: string) => sent.push(message) },
}));

// The server answers every save it accepts with a broadcast.
let answered = () => {};
const sockets = await import("../../server/modules/ui/websocket-server.ts");
mock.module("../../server/modules/ui/websocket-server.ts", () => ({
	...sockets,
	broadcastMsg: () => answered(),
}));

const { updateModemsState } = await import("../src/modules/modems/modems.ts");
const { buildModemsMessage } = await import(
	"../../server/modules/modems/modem-status.ts"
);
const { handleModems } = await import("../../server/modules/modems/modems.ts");
const { getModem, setModem } = await import(
	"../../server/modules/modems/modems-state.ts"
);
const { setup } = await import("../../server/modules/setup.ts");

const connection = "00000000-0000-4000-8000-000000000001";
const directory = mkdtempSync(join(tmpdir(), "belaui-modem-save-"));
const calls = join(directory, "calls");
const path = process.env.PATH;
process.env.PATH = `${directory}:${path}`;
writeFileSync(
	join(directory, "nmcli"),
	`#!/bin/sh
echo "$*" >> "${calls}"
case "$*" in
*GENERAL.STATE*) echo activated ;;
"conn down "*) echo "Connection successfully deactivated" ;;
esac
`,
);
chmodSync(join(directory, "nmcli"), 0o755);

function nmcli() {
	return existsSync(calls)
		? readFileSync(calls, "utf8").trimEnd().split("\n")
		: [];
}

/** The server holds this profile and the card shows it. */
function show(profile: Partial<NonNullable<Modem["config"]>> = {}) {
	setModem(0, {
		ifname: "wwan0",
		name: "Test modem",
		sim_network: "Example",
		network_type: {
			supported: {
				"3g4g": { label: "3g4g", allowed: "3g|4g", preferred: "4g" },
			},
			active: "3g4g",
		},
		config: {
			conn: connection,
			autoconfig: false,
			apn: "internet",
			username: "",
			password: "",
			roaming: false,
			network: "",
			...profile,
		},
		status: {
			connection: "connected",
			network: "Example",
			network_type: "4G",
			signal: 80,
			roaming: false,
		},
		available_networks: {
			"00101": { name: "Example", availability: "available" },
		},
	});
	$("#modemManager").empty();
	updateModemsState(
		buildModemsMessage() as unknown as Parameters<typeof updateModemsState>[0],
	);
}

function card(selector: string) {
	return $("#modemManager0").find(selector);
}

function chooseNetwork(id: string) {
	card(".network-selection-input").val(id).trigger("input");
}

/** Press Save and let the server handle exactly what the card sent. */
async function save() {
	expect(card(".save-button").prop("disabled")).toBe(false);
	card(".save-button").trigger("click");
	const message = JSON.parse(sent.at(-1) ?? "null");
	const { promise, resolve } = Promise.withResolvers<void>();
	answered = resolve;
	handleModems({} as WebSocket, message.modems);
	await promise;
	return message.modems.config;
}

beforeEach(() => {
	rmSync(calls, { force: true });
	setup.has_gsm_autoconfig = false;
	show();
});

afterAll(() => {
	process.env.PATH = path;
	rmSync(directory, { recursive: true });
});

test("a new APN is saved while the network is Automatic", async () => {
	expect(card(".network-selection-input option:selected").text()).toBe(
		"Automatic (selected)",
	);
	card(".apn-input").val("internet.example").trigger("input");
	expect((await save()).network).toBe("");

	const [modify, state, down, ...rest] = nmcli();
	expect(modify).toStartWith(`con modify ${connection} `);
	expect(modify).toContain("gsm.apn internet.example");
	expect(state).toContain("GENERAL.STATE");
	expect(down).toBe(`conn down ${connection}`);
	expect(rest).toEqual([]);
	expect(getModem(0)?.config?.apn).toBe("internet.example");
});

test("a save that leaves the profile unchanged keeps the modem connected", async () => {
	// Without roaming, a fixed network has no effect on the profile.
	show({ network: "00101" });
	chooseNetwork("");
	expect(await save()).toMatchObject({ roaming: false, network: "" });
	expect(nmcli()).toEqual([]);
});

test("switching from a fixed network back to Automatic reaches the profile", async () => {
	show({ roaming: true, network: "00101" });
	chooseNetwork("");
	expect((await save()).network).toBe("");

	const [modify] = nmcli();
	expect(modify).toContain("gsm.home-only no gsm.network-id  gsm.auto-config");
	expect(nmcli().at(-1)).toBe(`conn down ${connection}`);
	expect(getModem(0)?.config?.network).toBe("");
});
