import { afterEach, expect, spyOn, test } from "bun:test";
import http from "node:http";
import { createServer, type Server } from "node:net";

import { checkConnectivity } from "../modules/network/internet.ts";

let server: Server | undefined;
afterEach(() => void server?.close());

test("every check opens a new connection", async () => {
	// A kept-alive connection survives a route change and would hide it
	let connections = 0;
	const answering = createServer((socket) => {
		connections++;
		socket.on("error", () => {});
		socket.on("data", () => socket.write("HTTP/1.1 204 No Content\r\n\r\n"));
	});
	server = answering;
	const port = await new Promise<number>((resolve) =>
		answering.listen(0, "127.0.0.1", () => {
			const address = answering.address();
			resolve(typeof address === "object" && address ? address.port : 0);
		}),
	);

	// The check always uses port 80, which a test cannot open
	const { get } = http;
	const spy = spyOn(http, "get").mockImplementation(((
		options: http.RequestOptions,
		callback: (res: http.IncomingMessage) => void,
	) => get({ ...options, port }, callback)) as typeof http.get);
	try {
		for (let i = 1; i <= 3; i++) {
			expect(await checkConnectivity("127.0.0.1")).toBe(true);
			expect(connections).toBe(i);
		}
	} finally {
		spy.mockRestore();
	}
});
