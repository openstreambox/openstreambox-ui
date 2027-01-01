import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("modem save suite passes in isolation", async () => {
	const suite = fileURLToPath(
		new URL("../isolated-tests/modem-save.test.ts", import.meta.url),
	);
	const child = Bun.spawn([process.execPath, "test", suite], {
		stdout: "pipe",
		stderr: "pipe",
	});
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	const output = `${stdout}\n${stderr}`;
	if (exitCode !== 0) {
		throw new Error(
			`Isolated modem save tests failed (exit ${exitCode}):\n${output}`,
		);
	}
	expect(output).toMatch(/\b[1-9]\d* pass\b/);
});
