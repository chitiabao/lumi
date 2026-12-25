export { cn } from "cn"

export function shortVersion(version: string) {
  return version.length > 10 ? `…${version.slice(-8)}` : version;
}
