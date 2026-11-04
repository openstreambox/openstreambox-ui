import { afterEach, expect, spyOn, test } from "bun:test";
import { Resolver } from "node:dns";
import { dnsCacheResolve, resolveP } from "../modules/network/dns.ts";

type Answer = { after: number; addresses?: string[] };
type Callback = (error: Error | null, addresses: string[]) => void;

const spies: Array<{ mockRestore: () => void }> = [];

/** Answer A and AAAA queries after the given time, or with an error. */
function answer(a: Answer, aaaa: Answer) {
	const query = (reply: Answer) => (name: string, callback: Callback) => {
		// Every lookup first checks that DNS gives this name the right address.
		const { after, addresses } =
			name === "wellknown.belabox.net"
				? { after: 0, addresses: ["127.1.33.7"] }
				: reply;
		setTimeout(() => {
			if (addresses) callback(null, addresses);
			else callback(new Error("ENODATA"), []);
		}, after);
	};
	spies.push(
		spyOn(Resolver.prototype, "resolve4").mockImplementation(
			query(a) as unknown as Resolver["resolve4"],
		),
		spyOn(Resolver.prototype, "resolve6").mockImplementation(
			query(aaaa) as unknown as Resolver["resolve6"],
		),
	);
}

afterEach(() => {
	for (const spy of spies.splice(0)) spy.mockRestore();
});

const IPV4 = { addresses: ["192.0.2.10"] };
const IPV6 = { addresses: ["64:ff9b::c000:20a"] };

test("both families are returned with IPv4 first", async () => {
	answer({ after: 20, ...IPV4 }, { after: 0, ...IPV6 });
	expect(await dnsCacheResolve("relay.example")).toMatchObject({
		addrs: [...IPV4.addresses, ...IPV6.addresses],
		fromCache: false,
	});
});

test("a faster answer without IPv6 addresses does not fail the lookup", async () => {
	answer({ after: 20, ...IPV4 }, { after: 0 });
	expect((await dnsCacheResolve("relay.example")).addrs).toEqual(
		IPV4.addresses,
	);
});

test("the IPv4 address is returned when the IPv6 answer is too late", async () => {
	answer({ after: 0, ...IPV4 }, { after: 60_000, ...IPV6 });
	expect(await resolveP("relay.example", undefined, undefined, 50)).toEqual(
		IPV4.addresses,
	);
});

test("a name without an IPv4 address resolves to its IPv6 address", async () => {
	answer({ after: 0 }, { after: 20, ...IPV6 });
	expect((await dnsCacheResolve("relay.example")).addrs).toEqual(
		IPV6.addresses,
	);
});
