import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

/** Running processes; read from /proc on Linux, where slim images have no `ps`. */
export function listProcesses(): Array<{
  pid: number;
  parent: number;
  command: string;
}> {
  if (process.platform === "linux")
    return readdirSync("/proc")
      .filter((name) => /^\d+$/u.test(name))
      .flatMap((name) => {
        try {
          const status = readFileSync(`/proc/${name}/status`, "utf8");
          return [
            {
              pid: Number(name),
              parent: Number(/^PPid:\s+(\d+)$/mu.exec(status)?.[1] ?? 0),
              command: readFileSync(`/proc/${name}/cmdline`, "utf8")
                .split("\0")
                .join(" "),
            },
          ];
        } catch {
          return []; // It ended meanwhile.
        }
      });
  return execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  })
    .split("\n")
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line);
      return match
        ? [
            {
              pid: Number(match[1]),
              parent: Number(match[2]),
              command: match[3]!,
            },
          ]
        : [];
    });
}
