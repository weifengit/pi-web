import { networkInterfaces } from "node:os";

export interface LanAddress {
  /** The interface on this machine, such as `en0` or `utun4`. */
  name: string;
  /** The IPv4 address other devices may reach this machine at. */
  address: string;
}

// Physical interfaces first (the local network), then VPN tunnels (OpenVPN,
// WireGuard, EasyTier…), then anything else such as a bridge or container port.
const PHYSICAL_INTERFACE = /^(en|eth|wl|wlan)/i;
const TUNNEL_INTERFACE = /^(utun|tun|tap|wg|ppp)/i;

/**
 * The non-loopback IPv4 addresses another device on a shared network can open,
 * for the Settings › Web access QR code. Link-local `169.254.*` addresses only
 * work on the local segment and are left out.
 */
export function listLanAddresses(interfaces = networkInterfaces()): LanAddress[] {
  const found: (LanAddress & { rank: number })[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal || entry.address.startsWith("169.254.")) continue;
      const rank = PHYSICAL_INTERFACE.test(name) ? 0 : TUNNEL_INTERFACE.test(name) ? 1 : 2;
      found.push({ name, address: entry.address, rank });
    }
  }
  return found
    .sort((a, b) => a.rank - b.rank)
    .map(({ name, address }) => ({ name, address }));
}

/** The URLs other devices can open, built from the address list and the server's own scheme and port. */
export function lanAddressUrls(
  requestUrl: URL,
  interfaces = networkInterfaces(),
): { name: string; address: string; url: string }[] {
  const protocol = requestUrl.protocol === "https:" ? "https:" : "http:";
  const port = requestUrl.port;
  return listLanAddresses(interfaces).map(({ name, address }) => ({
    name,
    address,
    url: `${protocol}//${address}${port ? `:${port}` : ""}`,
  }));
}
