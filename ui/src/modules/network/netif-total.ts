/*
    belaUI - web UI for the BELABOX project
    Copyright (C) 2020-2022 BELABOX project

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.
    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

type Link = { ip?: string; ipv6?: string; enabled: boolean; tp: number };

export const toKbps = (bytesPerSecond: number) =>
	Math.round((bytesPerSecond * 8) / 1024);

/** What all links carry together, and how many of them can carry something. */
export function netifTotal(netifs: Record<string, Link>) {
	let kbps = 0;
	let usable = 0;
	let enabled = 0;
	const senderHasIpv6 = Object.values(netifs).some((link) => link.ipv6);
	for (const [name, link] of Object.entries(netifs)) {
		// clat<N> translates IPv4 for a modem, which counts the same traffic again
		const translated = name.startsWith("clat");
		if (!translated) kbps += toKbps(link.tp);
		if (translated && senderHasIpv6) continue;
		if (!link.ip && !link.ipv6) continue;
		usable++;
		if (link.enabled) enabled++;
	}
	const count = enabled === usable ? enabled : `${enabled} / ${usable}`;
	return { conns: `${count} conns`, throughput: `${kbps} Kbps` };
}
