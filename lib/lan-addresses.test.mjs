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
  en0: [entry("IPv4", "192.168.1.6"), entry("IPv6", "fe80::1", true)],
  bridge0: [entry("IPv4", "169.254.12.3")],
  docker0: [entry("IPv4", "172.17.0.1")],
};

test("lists reachable IPv4 addresses, physical interfaces first, then tunnels, then others", () => {
  assert.deepEqual(listLanAddresses(interfaces), [
    { name: "en0", address: "192.168.1.6" },
    { name: "utun4", address: "10.8.0.2" },
    { name: "docker0", address: "172.17.0.1" },
  ]);
});

test("builds URLs with the server's own scheme and port", () => {
  assert.deepEqual(lanAddressUrls(new URL("http://127.0.0.1:30141/api/web-settings"), interfaces), [
    { name: "en0", address: "192.168.1.6", url: "http://192.168.1.6:30141" },
    { name: "utun4", address: "10.8.0.2", url: "http://10.8.0.2:30141" },
    { name: "docker0", address: "172.17.0.1", url: "http://172.17.0.1:30141" },
  ]);
  assert.deepEqual(
    lanAddressUrls(new URL("https://web.example/api/web-settings"), { en0: [entry("IPv4", "192.168.1.6")] }),
    [{ name: "en0", address: "192.168.1.6", url: "https://192.168.1.6" }],
  );
});
