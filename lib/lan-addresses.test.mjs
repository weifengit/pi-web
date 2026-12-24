import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { listLanAddresses, lanAddressUrls } = await jiti.import("./lan-addresses.ts");

const entry = (family, address, internal = false) => ({ address, netmask: "255.255.255.0", family, mac: "00:00:00:00:00:00", internal, cidr: null });

const interfaces = {
  lo0: [entry("IPv4", "127.0.0.1", true)],
  utun4: [entry("IPv4", "10.8.0.2")],
  EasyTier: [entry("IPv4", "10.126.126.11")],
  en0: [entry("IPv4", "192.168.1.6"), entry("IPv6", "fe80::1", true)],
  bridge0: [entry("IPv4", "169.254.12.3")],
  docker0: [entry("IPv4", "172.17.0.1")],
};

test("lists reachable IPv4 addresses, physical interfaces first, then tunnels, then others", () => {
  assert.deepEqual(listLanAddresses(interfaces), [
    { name: "en0", address: "192.168.1.6", kind: "lan" },
    { name: "utun4", address: "10.8.0.2", kind: "vpn" },
    { name: "EasyTier", address: "10.126.126.11", kind: "easytier" },
    { name: "docker0", address: "172.17.0.1", kind: "other" },
  ]);
});

test("builds URLs with the server's own scheme and port", () => {
  assert.deepEqual(lanAddressUrls(new URL("http://127.0.0.1:30141/api/web-settings"), interfaces), [
    { name: "en0", address: "192.168.1.6", kind: "lan", url: "http://192.168.1.6:30141" },
    { name: "utun4", address: "10.8.0.2", kind: "vpn", url: "http://10.8.0.2:30141" },
    { name: "EasyTier", address: "10.126.126.11", kind: "easytier", url: "http://10.126.126.11:30141" },
    { name: "docker0", address: "172.17.0.1", kind: "other", url: "http://172.17.0.1:30141" },
  ]);
  assert.deepEqual(
    lanAddressUrls(new URL("https://web.example/api/web-settings"), { en0: [entry("IPv4", "192.168.1.6")] }),
    [{ name: "en0", address: "192.168.1.6", kind: "lan", url: "https://192.168.1.6" }],
  );
});

test("EasyTier's tunnel adapter is listed for the QR code and labelled", () => {
  const addresses = listLanAddresses({
    en0: [entry("IPv4", "192.168.3.29")],
    utun4: [entry("IPv4", "10.126.126.11")],
  });
  assert.deepEqual(addresses, [
    { name: "en0", address: "192.168.3.29", kind: "lan" },
    { name: "utun4", address: "10.126.126.11", kind: "vpn" },
  ]);
  assert.equal(
    lanAddressUrls(new URL("http://192.168.3.29:30141/api/web-settings"), {
      utun4: [entry("IPv4", "10.126.126.11")],
    })[0].url,
    "http://10.126.126.11:30141",
  );
});
