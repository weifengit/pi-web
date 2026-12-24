import { networkInterfaces } from "node:os";

export type LanAddressKind = "lan" | "easytier" | "vpn" | "other";

export interface LanAddress {
  /** The interface on this machine, such as `en0` or `utun4`. */
  name: string;
  /** The IPv4 address other devices may reach this machine at. */
  address: string;
  /** What the interface is, for the panel's badge (EasyTier uses utun/tun on macOS/Linux and its own name on Windows). */
  kind: LanAddressKind;
}

// Physical interfaces first (the local network), then VPN tunnels (OpenVPN,
// WireGuard, EasyTier…), then anything else such as a bridge or container port.
const PHYSICAL_INTERFACE = /^(en|eth|wl|wlan)/i;
const EASYTIER_INTERFACE = /easytier/i;
const TUNNEL_INTERFACE = /^(utun|tun|tap|wg|ppp)/i;
const ADDRESS_KIND_RANK: Record<LanAddressKind, number> = { lan: 0, easytier: 1, vpn: 1, other: 2 };

function addressKind(name: string): LanAddressKind {
  if (PHYSICAL_INTERFACE.test(name)) return "lan";
  if (EASYTIER_INTERFACE.test(name)) return "easytier";
  if (TUNNEL_INTERFACE.test(name)) return "vpn";
  return "other";
}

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
      const kind = addressKind(name);
      found.push({ name, address: entry.address, kind, rank: ADDRESS_KIND_RANK[kind] });
    }
  }
  return found
    .sort((a, b) => a.rank - b.rank)
    .map(({ name, address, kind }) => ({ name, address, kind }));
}

/** The URLs other devices can open, built from the address list and the server's own scheme and port. */
export function lanAddressUrls(
  requestUrl: URL,
  interfaces = networkInterfaces(),
): { name: string; address: string; kind: LanAddressKind; url: string }[] {
  const protocol = requestUrl.protocol === "https:" ? "https:" : "http:";
  const port = requestUrl.port;
  return listLanAddresses(interfaces).map(({ name, address, kind }) => ({
    name,
    address,
    kind,
    url: `${protocol}//${address}${port ? `:${port}` : ""}`,
  }));
}
