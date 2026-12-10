import { HttpError } from "../http/errors";

export type KnowledgeFaqPosition = "top" | "bottom";

export interface KnowledgeDisplaySettings {
  faqPosition: KnowledgeFaqPosition;
  showBreadcrumbs: boolean;
  showFaqs: boolean;
  showRelated: boolean;
  showToc: boolean;
  showHelpful: boolean;
  showReadingTime: boolean;
  showViewCount: boolean;
  showShare: boolean;
  showPrint: boolean;
  categoryArticlesPerPage: number;
  version: number;
  updatedAt: string | null;
}

const DEFAULTS: KnowledgeDisplaySettings = {
  faqPosition: "bottom",
  showBreadcrumbs: true,
  showFaqs: true,
  showRelated: true,
  showToc: true,
  showHelpful: true,
  showReadingTime: true,
  showViewCount: true,
  showShare: true,
  showPrint: true,
  categoryArticlesPerPage: 12,
  version: 0,
  updatedAt: null,
};

type SettingsRow = {
  faqPosition: string;
  showBreadcrumbs: number;
  showFaqs: number;
  showRelated: number;
  showToc: number;
  showHelpful: number;
  showReadingTime: number;
  showViewCount: number;
  showShare: number;
  showPrint: number;
  categoryArticlesPerPage: number;
  version: number;
  updatedAt: string;
};

const BOOLEAN_FIELDS = [
  "showBreadcrumbs", "showFaqs", "showRelated", "showToc", "showHelpful",
  "showReadingTime", "showViewCount", "showShare", "showPrint",
] as const;

export async function getKnowledgeDisplaySettings(database: D1Database): Promise<KnowledgeDisplaySettings> {
  const row = await database.prepare(
    `SELECT faq_position AS faqPosition,
            show_breadcrumbs AS showBreadcrumbs,
            show_faqs AS showFaqs,
            show_related AS showRelated,
            show_toc AS showToc,
            show_helpful AS showHelpful,
            show_reading_time AS showReadingTime,
            show_view_count AS showViewCount,
            show_share AS showShare,
            show_print AS showPrint,
            category_articles_per_page AS categoryArticlesPerPage,
            version, updated_at AS updatedAt
       FROM support_knowledge_display_settings
      WHERE setting_id='default' LIMIT 1`,
  ).first<SettingsRow>();
  if (!row) return { ...DEFAULTS };
  return {
    faqPosition: row.faqPosition === "top" ? "top" : "bottom",
    showBreadcrumbs: Boolean(row.showBreadcrumbs),
    showFaqs: Boolean(row.showFaqs),
    showRelated: Boolean(row.showRelated),
    showToc: Boolean(row.showToc),
    showHelpful: Boolean(row.showHelpful),
    showReadingTime: Boolean(row.showReadingTime),
    showViewCount: Boolean(row.showViewCount),
    showShare: Boolean(row.showShare),
    showPrint: Boolean(row.showPrint),
    categoryArticlesPerPage: Number(row.categoryArticlesPerPage),
    version: Number(row.version),
    updatedAt: row.updatedAt ?? null,
  };
}

export async function updateKnowledgeDisplaySettings(
  database: D1Database,
  input: {
    faqPosition?: unknown;
    showBreadcrumbs?: unknown;
    showFaqs?: unknown;
    showRelated?: unknown;
    showToc?: unknown;
    showHelpful?: unknown;
    showReadingTime?: unknown;
    showViewCount?: unknown;
    showShare?: unknown;
    showPrint?: unknown;
    categoryArticlesPerPage?: unknown;
    expectedVersion?: unknown;
    actorPrincipalId: string;
  },
  now = new Date().toISOString(),
): Promise<KnowledgeDisplaySettings> {
  if (!Number.isInteger(input.expectedVersion) || Number(input.expectedVersion) < 0) {
    throw new HttpError(400, "knowledge_display_version_required", "Reload Knowledge Base display settings before saving.");
  }
  if (input.faqPosition !== "top" && input.faqPosition !== "bottom") {
    throw new HttpError(400, "knowledge_display_faq_position_invalid", "Choose whether article FAQs appear above or below the article.");
  }
  for (const field of BOOLEAN_FIELDS) {
    if (typeof input[field] !== "boolean") {
      throw new HttpError(400, "knowledge_display_toggle_invalid", "Choose a valid value for every article display option.");
    }
  }
  if (!Number.isSafeInteger(input.categoryArticlesPerPage) ||
      Number(input.categoryArticlesPerPage) < 5 || Number(input.categoryArticlesPerPage) > 1000) {
    throw new HttpError(400, "knowledge_display_page_size_invalid", "Category articles per page must be between 5 and 1000.");
  }
  if (typeof input.actorPrincipalId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(input.actorPrincipalId)) {
    throw new HttpError(400, "knowledge_display_actor_invalid", "A valid administrator is required.");
  }

  const result = await database.prepare(
    `INSERT INTO support_knowledge_display_settings
       (setting_id,faq_position,show_breadcrumbs,show_faqs,show_related,show_toc,show_helpful,
        show_reading_time,show_view_count,show_share,show_print,category_articles_per_page,
        version,updated_by_principal_id,updated_at)
     VALUES ('default',?,?,?,?,?,?,?,?,?,?,?,1,?,?)
     ON CONFLICT(setting_id) DO UPDATE SET
       faq_position=excluded.faq_position,
       show_breadcrumbs=excluded.show_breadcrumbs,
       show_faqs=excluded.show_faqs,
       show_related=excluded.show_related,
       show_toc=excluded.show_toc,
       show_helpful=excluded.show_helpful,
       show_reading_time=excluded.show_reading_time,
       show_view_count=excluded.show_view_count,
       show_share=excluded.show_share,
       show_print=excluded.show_print,
       category_articles_per_page=excluded.category_articles_per_page,
       version=support_knowledge_display_settings.version+1,
       updated_by_principal_id=excluded.updated_by_principal_id,
       updated_at=excluded.updated_at
     WHERE support_knowledge_display_settings.version=?`,
  ).bind(
    input.faqPosition,
    input.showBreadcrumbs ? 1 : 0,
    input.showFaqs ? 1 : 0,
    input.showRelated ? 1 : 0,
    input.showToc ? 1 : 0,
    input.showHelpful ? 1 : 0,
    input.showReadingTime ? 1 : 0,
    input.showViewCount ? 1 : 0,
    input.showShare ? 1 : 0,
    input.showPrint ? 1 : 0,
    Number(input.categoryArticlesPerPage),
    input.actorPrincipalId,
    now,
    Number(input.expectedVersion),
  ).run();
  if (!result.success) throw new HttpError(503, "knowledge_display_save_failed", "Knowledge Base display settings could not be saved.");
  if ((result.meta.changes ?? 0) !== 1) {
    throw new HttpError(409, "knowledge_display_conflict", "Knowledge Base display settings changed in another session. Reload and try again.");
  }
  return getKnowledgeDisplaySettings(database);
}
