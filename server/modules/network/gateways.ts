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

import { execP } from "../../helpers/exec.ts";
import { logger } from "../../helpers/logger.ts";
import { getms } from "../../helpers/time.ts";
import {
	notificationBroadcast,
	notificationRemove,
} from "../ui/notifications.ts";
import { dnsCacheResolve, dnsCacheValidate } from "./dns.ts";
import { CONNECTIVITY_CHECK_DOMAIN, checkConnectivity } from "./internet.ts";
import {
	getNetworkInterfaces,
	netIfGetErrorMsg,
} from "./network-interfaces.ts";

export const UPDATE_GW_INT = 2000;

let updateGwLock = false;
let updateGwLastRun = 0;
let updateGwQueue = true;

async function clear_default_gws() {
	try {
		while (true) {
			await execP("ip route del default");
		}
	} catch (err) {
		return;
	}
}

export function queueUpdateGw() {
	updateGwQueue = true;
	updateGwWrapper();
}

/** The default route from the link's own table, or the one its check just used. */
async function defaultRouteOf(link: string, source: string, target: string) {
	try {
		const own = (await execP(`ip route show table ${link} default`)).stdout;
		if (own.trim()) return own;
	} catch {
		// Not every link has a table that is named after it
	}

	const used = (await execP(`ip route get ${target} from ${source}`)).stdout;
	const path = used.match(/( via \S+)? dev \S+/)?.[0];
	if (!path) throw new Error(`no default route for ${link}`);
	return `default${path}`;
}

async function updateGw() {
	let addrs: Array<string>;
	let fromCache = false;
	try {
		const resolveResult = await dnsCacheResolve(CONNECTIVITY_CHECK_DOMAIN, "a");
		addrs = resolveResult.addrs;
		fromCache = resolveResult.fromCache;
	} catch (err) {
		logger.warn(`Failed to resolve ${CONNECTIVITY_CHECK_DOMAIN}: ${err}`);
		return false;
	}

	for (const addr of addrs) {
		if (await checkConnectivity(addr)) {
			if (!fromCache) dnsCacheValidate(CONNECTIVITY_CHECK_DOMAIN);

			logger.info("Internet reachable via the default route");
			notificationRemove("no_internet");

			return true;
		}
	}

	// A link without IPv4 is enough. Asked by name, the system picks the family.
	const ipv6Works =
		Object.values(getNetworkInterfaces()).some((i) => !i.ip) &&
		(await checkConnectivity(CONNECTIVITY_CHECK_DOMAIN));
	if (ipv6Works) {
		logger.info("Internet reachable over IPv6");
		notificationRemove("no_internet");
	} else {
		notificationBroadcast(
			"no_internet",
			"warning",
			"No Internet connectivity via the default connection, re-checking all connections...",
			10,
			true,
			false,
		);
	}

	const netif = getNetworkInterfaces();
	let goodIf: { name: string; source: string; target: string } | undefined;
	for (const addr of addrs) {
		for (const i in netif) {
			const networkInterface = netif[i];
			// Without an address of its own, the probe would use another interface
			if (!networkInterface?.ip) continue;

			const error = netIfGetErrorMsg(networkInterface);
			if (error) {
				logger.warn(
					`Not probing internet connectivity via ${i} (${networkInterface.ip}): ${error}`,
				);
				continue;
			}

			logger.info(
				`Probing internet connectivity via ${i} (${networkInterface.ip})`,
			);
			if (await checkConnectivity(addr, networkInterface.ip)) {
				logger.info(`Internet reachable via ${i} (${networkInterface.ip})`);
				if (!fromCache) dnsCacheValidate(CONNECTIVITY_CHECK_DOMAIN);

				goodIf = { name: i, source: networkInterface.ip, target: addr };
				break;
			}
		}
	}

	if (goodIf) {
		try {
			const gw = await defaultRouteOf(
				goodIf.name,
				goodIf.source,
				goodIf.target,
			);
			await clear_default_gws();

			const route = `ip route add ${gw}`;
			await execP(route);

			logger.info(`Set default route: ${route}`);
			notificationRemove("no_internet");

			return true;
		} catch (err) {
			logger.warn(`Error updating the default route: ${err}`);
			return false;
		}
	}

	return ipv6Works;
}

export async function updateGwWrapper() {
	// Do nothing if no request is queued
	if (!updateGwQueue) return;

	// Rate limit
	const ts = getms();
	const to = updateGwLastRun + UPDATE_GW_INT;
	if (ts < to) return;

	// Don't allow simultaneous execution
	if (updateGwLock) return;

	// Proceeding, update status
	updateGwLastRun = ts;
	updateGwLock = true;
	updateGwQueue = false;

	const r = await updateGw();
	if (!r) {
		updateGwQueue = true;
	}
	updateGwLock = false;
}
