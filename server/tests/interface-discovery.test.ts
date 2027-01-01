import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const fixture = fileURLToPath(
	new URL("./fixtures/interface-discovery.ts", import.meta.url),
);

for (const [sender, ...setting] of [
	["of the BELABOX image"],
	["that supports IPv6", "--ipv6"],
] as const) {
	test(`discovered links become source addresses for a sender ${sender}`, async () => {
		const child = Bun.spawn([process.execPath, fixture, ...setting], {
			stdout: "pipe",
			stderr: "pipe",
		});
		const [exitCode, stdout, stderr] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
		expect(stdout).toBe("interface discovery checks passed\n");
	});
}
