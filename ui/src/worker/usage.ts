// Tail events arrive after the producer finishes, including work done in waitUntil.
import { allProjects, projectNamed, type ListedProject } from "./projects.ts";
import { isStorybookOrigin } from "./storybook-origins.ts";

type Activity = "sync" | "review" | "storybook" | "shared";
type Attribution = readonly [string, Activity];
const shared: Attribution = ["shared", "shared"];

function attribute(rawUrl: string, env: { APP_ORIGIN: string; STORYBOOK_SITE: string }, projects: readonly ListedProject[]): Attribution {
  const url = new URL(rawUrl);
  const parts = url.pathname.split("/").slice(1, 5);
  let path: string[];
  try {
    path = parts.map(decodeURIComponent);
  } catch {
    return shared;
  }
  const [first, second, third, fourth] = path;
  // A private project's has a pass between the two.
  if (isStorybookOrigin(url, env.STORYBOOK_SITE) && (second === "built-storybooks" || third === "built-storybooks")) {
    const project = projects.find((p) => p.id === first);
    return project ? [project.id, "storybook"] : shared;
  }
  if (url.origin !== env.APP_ORIGIN) return shared;
  if (first === "api") {
    const project = second === "repositories" ? projectNamed(projects, third, fourth)
      : second === "projects" ? projects.find((p) => p.id === third) : undefined;
    return project ? [project.id, "sync"] : shared;
  }
  const project = projectNamed(projects, first, second);
  return project ? [project.id, "review"] : shared;
}

interface FetchTrace {
  readonly scriptName: string | null;
  readonly event: { readonly request?: { readonly url: string } } | null;
  readonly eventTimestamp: number | null;
  readonly cpuTime: number;
}

interface UsageEnv {
  APP_ORIGIN: string;
  STORYBOOK_SITE: string;
  /** As `selfie-app` has it. Without it, a private project's usage counts as shared. */
  PRIVATE_PROJECTS?: string;
  USAGE: { writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void };
}

export default {
  tail(events: readonly FetchTrace[], env: UsageEnv) {
    const projects = allProjects(env.PRIVATE_PROJECTS);
    const groups = new Map<string, { project: string; activity: Activity; day: string; requests: number; cpuMs: number }>();
    for (const trace of events) {
      if (trace.scriptName !== "selfie-app" || !trace.event?.request || trace.eventTimestamp === null) continue;
      const [project, activity] = attribute(trace.event.request.url, env, projects);
      const day = new Date(trace.eventTimestamp).toISOString().slice(0, 10);
      const key = [project, activity, day].join("/");
      const group = groups.get(key) ?? { project, activity, day, requests: 0, cpuMs: 0 };
      group.requests++;
      group.cpuMs += trace.cpuTime;
      groups.set(key, group);
    }
    for (const { project, activity, day, requests, cpuMs } of groups.values()) {
      env.USAGE.writeDataPoint({ indexes: [project], blobs: [activity, day], doubles: [cpuMs, requests] });
    }
  },
};
