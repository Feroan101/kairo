import { Link, useParams, useSearchParams } from "react-router-dom";
import { useDrafts } from "../store/drafts";
import { DraftsPage } from "./DraftsPage";
import { WorkspacePage } from "./WorkspacePage";

export function NewTaskPage() {
  const { orgId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const drafts = useDrafts((s) => s.drafts);
  const activeTab = searchParams.get("tab") === "drafts" ? "drafts" : "task";

  function tabHref(tab: "task" | "drafts"): string {
    const params = new URLSearchParams(searchParams);
    params.set("tab", tab);
    return `/orgs/${orgId}/new?${params.toString()}`;
  }

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-text min-[1024px]:text-2xl">New task</h1>
        <p className="mt-1 text-sm text-text2">
          Describe the outcome, check the route, and run it or save it for later.
        </p>
      </div>

      <nav aria-label="Task views" className="border-b border-line">
        <div className="flex items-center gap-1">
          <Link
            to={tabHref("task")}
            aria-current={activeTab === "task" ? "page" : undefined}
            className={`kairo-touch -mb-px border-b-2 px-3 py-2.5 text-sm transition-colors duration-150 ${
              activeTab === "task"
                ? "border-accent-ink font-semibold text-text"
                : "border-transparent font-medium text-text2 hover:text-text"
            }`}
          >
            Task
          </Link>
          <Link
            to={tabHref("drafts")}
            aria-current={activeTab === "drafts" ? "page" : undefined}
            className={`kairo-touch -mb-px flex items-center gap-2 border-b-2 px-3 py-2.5 text-sm transition-colors duration-150 ${
              activeTab === "drafts"
                ? "border-accent-ink font-semibold text-text"
                : "border-transparent font-medium text-text2 hover:text-text"
            }`}
          >
            <span>Drafts</span>
            <span className="font-mono text-xs text-text2 tabular-nums">{drafts.length}</span>
          </Link>
        </div>
      </nav>

      {activeTab === "drafts" ? <DraftsPage embedded /> : <WorkspacePage embedded />}
    </div>
  );
}
