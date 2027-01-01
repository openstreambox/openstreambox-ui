import { expect, test } from "bun:test";
import { netifTotal } from "../src/modules/network/netif-total.ts";

const mbps = (1024 * 1024) / 8;
const lan = { ip: "192.0.2.10", enabled: true, tp: mbps };
const modem = { ip: "198.51.100.20", enabled: true, tp: 2 * mbps };

test("the total adds up the links and counts the ones in use", () => {
	expect(netifTotal({ eth0: lan, wwan0: modem })).toEqual({
		conns: "2 conns",
		throughput: "3072 Kbps",
	});
	expect(
		netifTotal({ eth0: lan, wwan0: { ...modem, enabled: false } }),
	).toEqual({ conns: "1 / 2 conns", throughput: "3072 Kbps" });
});

test("a modem that only has IPv6 is a connection", () => {
	const ipv6Modem = { ipv6: "2001:db8::20", enabled: true, tp: mbps };
	expect(netifTotal({ eth0: lan, wwan0: ipv6Modem })).toEqual({
		conns: "2 conns",
		throughput: "2048 Kbps",
	});
});

test("a modem and the link that translates IPv4 for it count once", () => {
	const ipv6Modem = { enabled: true, tp: 2 * mbps };
	const translated = { ip: "10.254.0.3", enabled: true, tp: 2 * mbps };
	expect(netifTotal({ wwan0: ipv6Modem, clat3: translated })).toEqual({
		conns: "1 conns",
		throughput: "2048 Kbps",
	});
	// The sender uses the modem itself, or only the translated link
	const ipv6 = "2001:db8::20";
	expect(
		netifTotal({
			eth0: lan,
			wwan0: { ...ipv6Modem, ipv6 },
			clat3: translated,
		}),
	).toEqual({ conns: "2 conns", throughput: "3072 Kbps" });
	expect(
		netifTotal({
			eth0: lan,
			wwan0: ipv6Modem,
			clat3: { ...translated, enabled: false },
		}),
	).toEqual({ conns: "1 / 2 conns", throughput: "3072 Kbps" });
});
