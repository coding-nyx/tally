import { useState } from "react";
import { ExternalLink, Link2, Plus, X } from "lucide-react";
import { useAction, useOp } from "@/lib/api";
import { usePrefs } from "@/lib/prefs";
import { Button, Field, Input, Panel, Select } from "@/components/ui/primitives";
import type { ExternalLinkView, LinkApp, LinkRelation, TallyLinkSourceType } from "@/lib/core/links.server";

const ENTITY_TYPES_BY_APP: Record<LinkApp, readonly string[]> = {
  sapphire: ["project", "work_item", "note", "cycle", "meeting", "folder"],
  almanac: ["vault_item", "entry", "review", "soul_record", "open_loop", "entity"],
  tally: ["account", "transaction", "holding", "loan", "card", "subscription", "salary_fy", "budget", "money_flow"],
};

const RELATIONS: readonly LinkRelation[] = [
  "funds_project",
  "reimburses",
  "evidence_for",
  "related",
  "reviewed_in",
  "promotes_to",
  "promoted_from",
];

function resolveHref(link: ExternalLinkView): string {
  const base =
    link.app === "sapphire"
      ? "/notes"
      : link.app === "almanac"
        ? "/journal"
        : (import.meta.env.BASE_URL || "/finance/").replace(/\/+$/, "");
  if (!link.urlPath) return `${base}/`;
  if (/^https?:\/\//i.test(link.urlPath)) return link.urlPath;
  if (link.urlPath.startsWith(base)) return link.urlPath;
  return `${base}${link.urlPath.startsWith("/") ? "" : "/"}${link.urlPath}`;
}

export function ExternalLinksPanel({
  sourceType,
  sourceId,
  className = "",
}: {
  sourceType: TallyLinkSourceType;
  sourceId: string;
  className?: string;
}) {
  const { currency } = usePrefs();
  const links = useOp<ExternalLinkView[]>("list_external_links", {
    currency,
    sourceType,
    sourceId,
  });
  const upsert = useAction("upsert_external_link", {
    success: "Ecosystem link attached",
    onSuccess: () => {
      setExternalId("");
      setLabel("");
      setUrlPath("");
      setOpenForm(false);
    },
  });
  const remove = useAction("delete_external_link", { success: "Link removed" });

  const [openForm, setOpenForm] = useState(false);
  const [app, setApp] = useState<LinkApp>("sapphire");
  const [entityType, setEntityType] = useState<string>(ENTITY_TYPES_BY_APP.sapphire[0]);
  const [relation, setRelation] = useState<LinkRelation>("funds_project");
  const [externalId, setExternalId] = useState("");
  const [label, setLabel] = useState("");
  const [urlPath, setUrlPath] = useState("");

  const handleAppChange = (next: LinkApp) => {
    setApp(next);
    setEntityType(ENTITY_TYPES_BY_APP[next][0]);
  };

  return (
    <Panel
      title={
        <span className="inline-flex items-center gap-2">
          <Link2 className="size-4 text-accent" />
          Ecosystem Links
        </span>
      }
      subtitle="Link this record to Sapphire projects/work items or Almanac vault documents & reviews."
      className={className}
      action={
        <Button size="sm" variant="outline" onClick={() => setOpenForm((v) => !v)}>
          <Plus className="size-3.5" /> {openForm ? "Cancel" : "Link"}
        </Button>
      }
    >
      {links.data?.length ? (
        <div className="flex flex-wrap gap-2">
          {links.data.map((l) => (
            <span
              key={l.id}
              className="inline-flex items-center gap-1.5 rounded-full border border-line bg-subtle px-2.5 py-1 text-xs"
            >
              <span className="font-mono text-[10px] uppercase text-accent">{l.app}</span>
              {l.relation !== "related" ? (
                <span className="font-mono text-[10px] text-faint">
                  {l.relation.replace(/_/g, " ")}
                </span>
              ) : null}
              <a
                href={resolveHref(l)}
                className="inline-flex items-center gap-1 font-medium text-ink hover:underline"
              >
                {l.label}
                <ExternalLink className="size-3 text-faint" />
              </a>
              <button
                type="button"
                aria-label={`Remove link ${l.label}`}
                onClick={() => remove.mutate({ id: l.id })}
                className="ml-0.5 text-faint hover:text-expense"
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      ) : !openForm ? (
        <p className="text-sm text-muted">No cross-app links attached yet.</p>
      ) : null}

      {openForm ? (
        <form
          className="mt-3 grid grid-cols-1 gap-3 rounded-md border border-line bg-subtle p-3 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!externalId.trim() || !label.trim()) return;
            upsert.mutate({
              currency,
              sourceType,
              sourceId,
              app,
              entityType,
              externalId: externalId.trim(),
              relation,
              label: label.trim(),
              urlPath: urlPath.trim(),
            });
          }}
        >
          <Field label="Target App">
            <Select value={app} onChange={(e) => handleAppChange(e.target.value as LinkApp)}>
              <option value="sapphire">Sapphire</option>
              <option value="almanac">Almanac</option>
              <option value="tally">Tally</option>
            </Select>
          </Field>
          <Field label="Entity Type">
            <Select value={entityType} onChange={(e) => setEntityType(e.target.value)}>
              {ENTITY_TYPES_BY_APP[app].map((t) => (
                <option key={t} value={t}>
                  {t.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Relation">
            <Select value={relation} onChange={(e) => setRelation(e.target.value as LinkRelation)}>
              {RELATIONS.map((rel) => (
                <option key={rel} value={rel}>
                  {rel.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="External ID">
            <Input
              required
              value={externalId}
              onChange={(e) => setExternalId(e.target.value)}
              placeholder="UUID or identifier"
            />
          </Field>
          <Field label="Display Label">
            <Input
              required
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Home Server Hosting"
            />
          </Field>
          <Field label="URL Path (optional)">
            <Input
              value={urlPath}
              onChange={(e) => setUrlPath(e.target.value)}
              placeholder="/vault or /projects/..."
            />
          </Field>
          <div className="sm:col-span-3 flex justify-end">
            <Button type="submit" size="sm" variant="primary" loading={upsert.isPending}>
              Attach Link
            </Button>
          </div>
        </form>
      ) : null}
    </Panel>
  );
}
