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
  Changes modem settings the way a user does: the server's own status message
  renders the card, its buttons send the card's messages, and the server's
  handler turns them into nmcli and mmcli calls. Only those two are stand-ins.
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
Object.assign(globalThis, { $, jQuery: $, confirm: () => true });

const sent: string[] = [];
mock.module("../src/modules/ui/websocket.ts", () => ({
	ws: { send: (message: string) => sent.push(message) },
}));

// nmcli comes from PATH, mmcli from the setup, which is read on first import.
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
writeFileSync(
	join(directory, "mmcli"),
	`#!/bin/sh
cat <<'END'
modem.3gpp.scan-networks.length    : 2
modem.3gpp.scan-networks.value[1]  : operator-code: 00101, operator-name: Example, access-technologies: lte, availability: current
modem.3gpp.scan-networks.value[2]  : operator-code: 00102, operator-name: Example 2, access-technologies: lte, availability: available
END
`,
);
chmodSync(join(directory, "mmcli"), 0o755);
const { setup } = await import("../../server/modules/setup.ts");
setup.mmcli_binary = join(directory, "mmcli");

type Modems = Parameters<typeof updateModemsState>[0];

// The server answers every accepted message with a broadcast.
let answered: (answer: { modems: Modems }) => void = () => {};
const sockets = await import("../../server/modules/ui/websocket-server.ts");
mock.module("../../server/modules/ui/websocket-server.ts", () => ({
	...sockets,
	broadcastMsg: (_type: string, answer: { modems: Modems }) => answered(answer),
}));

const { updateModemsState } = await import("../src/modules/modems/modems.ts");
const { buildModemsMessage } = await import(
	"../../server/modules/modems/modem-status.ts"
);
const { handleModems } = await import("../../server/modules/modems/modems.ts");
const { getModem, setModem } = await import(
	"../../server/modules/modems/modems-state.ts"
);

const connection = "00000000-0000-4000-8000-000000000001";

function nmcli() {
	return existsSync(calls)
		? readFileSync(calls, "utf8").trimEnd().split("\n")
		: [];
}

/** The server holds this profile and the card shows it. */
function show(
	profile: Partial<NonNullable<Modem["config"]>> = {},
	networks: Modem["available_networks"] = {
		"00101": { name: "Example", availability: "available" },
	},
) {
	setModem(0, {
		ifname: "wwan0",
		name: "Test modem",
		sim_network: "Example",
		network_type: {
			supported: {
				"3g4g": { allowed: "3g|4g", preferred: "4g" },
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
		available_networks: networks,
	});
	$("#modemManager").empty();
	updateModemsState(buildModemsMessage() as unknown as Modems);
}

function card(selector: string) {
	return $("#modemManager0").find(selector);
}

function chooseNetwork(id: string) {
	card(".network-selection-input").val(id).trigger("input");
}

/** Press a button and let the server handle exactly what the card sends. */
async function press(button: string) {
	expect(card(button).prop("disabled")).toBe(false);
	card(button).trigger("click");
	const message = JSON.parse(sent.at(-1) ?? "null");
	const { promise, resolve } = Promise.withResolvers<{ modems: Modems }>();
	answered = resolve;
	handleModems({} as WebSocket, message.modems);
	return { message: message.modems, answer: await promise };
}

async function save() {
	return (await press(".save-button")).message.config;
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

test("a network found by a scan can be chosen and saved", async () => {
	show({ roaming: true }, {});
	const { answer } = await press(".network-scan-button");
	updateModemsState(answer.modems);
	expect(card(".network-scan-button").text()).toBe("Scan");
	expect(card(".network-scan-button").prop("disabled")).toBe(false);

	chooseNetwork("00102");
	expect((await save()).network).toBe("00102");
	expect(nmcli().at(-3)).toContain("gsm.network-id 00102");
	expect(getModem(0)?.config?.network).toBe("00102");
});

test("a saved network that a scan reports as forbidden is kept", async () => {
	show(
		{ roaming: true, network: "00103" },
		{ "00103": { name: "Example 3", availability: "forbidden" } },
	);
	card(".apn-input").val("internet.example").trigger("input");
	expect((await save()).network).toBe("00103");
	expect(nmcli()[0]).toContain("gsm.network-id 00103");
});
