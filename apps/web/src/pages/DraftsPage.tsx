import { BookmarkSimple, Plus, Trash } from "@phosphor-icons/react";
import { Link, useParams } from "react-router-dom";
import { Badge, buttonClass, Panel } from "../components/ui";
import { useDrafts } from "../store/drafts";

export function DraftsPage({ embedded = false }: { embedded?: boolean }) {
  const { orgId = "" } = useParams();
  const drafts = useDrafts((s) => s.drafts);
  const remove = useDrafts((s) => s.remove);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-text2">
          Drafts stay in this browser until you start them. They are not shared with your team.
        </p>
        {!embedded && (
          <Link to={`/orgs/${orgId}/new`} className={buttonClass("primary", "kairo-touch")}>
            <Plus size={16} aria-hidden="true" />
            New task
          </Link>
        )}
      </div>

      <Panel className="divide-y divide-line overflow-hidden">
        {drafts.map((draft) => (
          <div
            key={draft.id}
            className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span dir="auto" className="break-words font-medium text-text">
                  {draft.title}
                </span>
                <Badge>Draft</Badge>
              </div>
              <div dir="auto" className="mt-1 line-clamp-2 break-words text-sm text-text2">
                {draft.task}
              </div>
              <div className="mt-2 text-xs text-text2">
                Saved {new Date(draft.updatedAt).toLocaleString()}
              </div>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <Link
                to={`/orgs/${orgId}/new?draft=${encodeURIComponent(draft.id)}`}
                className={buttonClass("secondary", "kairo-touch")}
              >
                Resume draft
              </Link>
              <button
                type="button"
                onClick={() => remove(draft.id)}
                aria-label={`Delete draft ${draft.title}`}
                className={`${buttonClass("danger", "kairo-touch icon-btn w-9 px-0")}`}
              >
                <Trash size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
        ))}
        {drafts.length === 0 && (
          <div className="flex flex-col items-start gap-4 p-6">
            <div className="flex items-start gap-3 text-sm text-text2">
              <BookmarkSimple
                size={24}
                weight="light"
                className="mt-0.5 shrink-0 text-text2"
                aria-hidden="true"
              />
              <p>
                No saved drafts yet. Use Save draft in the task composer to keep a task here before
                running it.
              </p>
            </div>
            <Link to={`/orgs/${orgId}/new?tab=task`} className={buttonClass("secondary")}>
              <Plus size={16} aria-hidden="true" />
              Write a task
            </Link>
          </div>
        )}
      </Panel>
    </div>
  );
}
