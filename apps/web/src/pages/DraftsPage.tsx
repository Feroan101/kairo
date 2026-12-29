import { Bookmark, Plus, Trash2 } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import { Badge, Button, Empty, Panel } from "../components/ui";
import { useDrafts } from "../store/drafts";

export function DraftsPage() {
  const { orgId = "" } = useParams();
  const drafts = useDrafts((s) => s.drafts);
  const remove = useDrafts((s) => s.remove);

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-muted">
            <Bookmark size={14} /> Saved tasks
          </div>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight">Pick up where you left off</h1>
          <p className="mt-1 text-sm text-muted">
            Drafts stay in this browser until you start them.
          </p>
        </div>
        <Link to={`/orgs/${orgId}/workspace`}>
          <Button>
            <span className="flex items-center gap-2">
              <Plus size={15} /> New task
            </span>
          </Button>
        </Link>
      </div>
      <Panel className="divide-y divide-line">
        {drafts.map((draft) => (
          <div
            key={draft.id}
            className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <div className="truncate font-medium">{draft.title}</div>
                <Badge>Draft</Badge>
              </div>
              <div className="mt-1 line-clamp-2 text-sm text-muted">{draft.task}</div>
              <div className="mt-2 text-xs text-muted">
                Saved {new Date(draft.updatedAt).toLocaleString()}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link to={`/orgs/${orgId}/workspace?draft=${encodeURIComponent(draft.id)}`}>
                <Button tone="ghost">Resume</Button>
              </Link>
              <Button tone="danger" onClick={() => remove(draft.id)} aria-label="Delete draft">
                <Trash2 size={15} />
              </Button>
            </div>
          </div>
        ))}
        {drafts.length === 0 && (
          <div className="p-6">
            <Empty>No saved drafts yet. Use “Save draft” on a task to see it here.</Empty>
          </div>
        )}
      </Panel>
    </div>
  );
}
