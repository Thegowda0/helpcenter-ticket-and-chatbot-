import { HttpError } from "../http/errors";

const NORMALIZED = /^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface KnowledgeSearchSynonym {
  synonymId: string;
  canonicalTerm: string;
  synonyms: string[];
  status: "active" | "inactive";
  createdAt: string;
  updatedAt: string;
}

type SynonymRow = {
  synonymId: string;
  canonicalTerm: string;
  synonymsJson: string;
  status: "active" | "inactive";
  createdAt: string;
  updatedAt: string;
};

export function normalizeKnowledgeSynonym(value: unknown, field: string): { display: string; normalized: string } {
  if (typeof value !== "string") throw new HttpError(400, "knowledge_synonym_invalid", `Enter a valid ${field}.`);
  const display = value.trim().replace(/\s+/g, " ");
  const normalized = display.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
  if (display.length < 2 || display.length > 80 || !normalized || normalized.length > 80 || !NORMALIZED.test(normalized)) {
    throw new HttpError(400, "knowledge_synonym_invalid", `${field} must be 2–80 letters or numbers.`);
  }
  return { display, normalized };
}

function mapRow(row: SynonymRow): KnowledgeSearchSynonym {
  let synonyms: unknown;
  try { synonyms = JSON.parse(row.synonymsJson); } catch { synonyms = []; }
  return {
    synonymId: row.synonymId,
    canonicalTerm: row.canonicalTerm,
    synonyms: Array.isArray(synonyms) ? synonyms.filter((item): item is string => typeof item === "string") : [],
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function validateInput(input: { canonicalTerm?: unknown; synonyms?: unknown; status?: unknown }) {
  const canonical = normalizeKnowledgeSynonym(input.canonicalTerm, "canonical term");
  if (!Array.isArray(input.synonyms) || input.synonyms.length > 10) {
    throw new HttpError(400, "knowledge_synonyms_invalid", "Add up to 10 alternative search terms.");
  }
  const seen = new Set([canonical.normalized]);
  const synonyms: string[] = [];
  for (const value of input.synonyms) {
    const item = normalizeKnowledgeSynonym(value, "alternative term");
    if (seen.has(item.normalized)) continue;
    seen.add(item.normalized);
    synonyms.push(item.display);
  }
  const status = input.status ?? "active";
  if (status !== "active" && status !== "inactive") {
    throw new HttpError(400, "knowledge_synonym_status_invalid", "Choose whether this synonym rule is active or inactive.");
  }
  return { canonicalTerm: canonical.display, normalizedTerm: canonical.normalized, synonyms, status: status as "active" | "inactive" };
}

export async function listKnowledgeSearchSynonyms(database: D1Database): Promise<KnowledgeSearchSynonym[]> {
  const result = await database.prepare(
    `SELECT synonym_id AS synonymId,canonical_term AS canonicalTerm,synonyms_json AS synonymsJson,
            status,created_at AS createdAt,updated_at AS updatedAt
       FROM support_knowledge_search_synonyms
      ORDER BY normalized_term ASC LIMIT 500`,
  ).all<SynonymRow>();
  if (!result.success) throw new HttpError(503, "knowledge_synonyms_unavailable", "Search synonym rules are temporarily unavailable.");
  return result.results.map(mapRow);
}

export async function createKnowledgeSearchSynonym(
  database: D1Database,
  input: { canonicalTerm?: unknown; synonyms?: unknown; status?: unknown },
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeSearchSynonym> {
  if (!ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_synonym_actor_invalid", "The administrator identity is invalid.");
  const value = validateInput(input);
  const existing = await database.prepare("SELECT synonym_id FROM support_knowledge_search_synonyms WHERE normalized_term=? LIMIT 1")
    .bind(value.normalizedTerm).first<{ synonym_id: string }>();
  if (existing) throw new HttpError(409, "knowledge_synonym_exists", "A rule already exists for this canonical term.");
  const synonymId = crypto.randomUUID();
  const result = await database.prepare(
    `INSERT INTO support_knowledge_search_synonyms
      (synonym_id,canonical_term,normalized_term,synonyms_json,status,created_by_principal_id,updated_by_principal_id,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).bind(synonymId,value.canonicalTerm,value.normalizedTerm,JSON.stringify(value.synonyms),value.status,actorPrincipalId,actorPrincipalId,now,now).run();
  if (!result.success) throw new HttpError(503, "knowledge_synonym_save_failed", "The search synonym rule could not be saved.");
  return { synonymId,canonicalTerm:value.canonicalTerm,synonyms:value.synonyms,status:value.status,createdAt:now,updatedAt:now };
}

export async function updateKnowledgeSearchSynonym(
  database: D1Database,
  synonymId: string,
  input: { canonicalTerm?: unknown; synonyms?: unknown; status?: unknown },
  actorPrincipalId: string,
  now = new Date().toISOString(),
): Promise<KnowledgeSearchSynonym> {
  if (!ID.test(synonymId) || !ID.test(actorPrincipalId)) throw new HttpError(400, "knowledge_synonym_id_invalid", "The search synonym identifier is invalid.");
  const existing = await database.prepare("SELECT created_at AS createdAt FROM support_knowledge_search_synonyms WHERE synonym_id=? LIMIT 1")
    .bind(synonymId).first<{ createdAt: string }>();
  if (!existing) throw new HttpError(404, "knowledge_synonym_not_found", "The search synonym rule was not found.");
  const value = validateInput(input);
  const conflict = await database.prepare("SELECT synonym_id FROM support_knowledge_search_synonyms WHERE normalized_term=? AND synonym_id<>? LIMIT 1")
    .bind(value.normalizedTerm,synonymId).first<{ synonym_id: string }>();
  if (conflict) throw new HttpError(409, "knowledge_synonym_exists", "A rule already exists for this canonical term.");
  const result = await database.prepare(
    `UPDATE support_knowledge_search_synonyms SET canonical_term=?,normalized_term=?,synonyms_json=?,status=?,
       updated_by_principal_id=?,updated_at=? WHERE synonym_id=?`,
  ).bind(value.canonicalTerm,value.normalizedTerm,JSON.stringify(value.synonyms),value.status,actorPrincipalId,now,synonymId).run();
  if (!result.success) throw new HttpError(503, "knowledge_synonym_save_failed", "The search synonym rule could not be updated.");
  return { synonymId,canonicalTerm:value.canonicalTerm,synonyms:value.synonyms,status:value.status,createdAt:existing.createdAt,updatedAt:now };
}

export async function deleteKnowledgeSearchSynonym(database: D1Database, synonymId: string): Promise<void> {
  if (!ID.test(synonymId)) throw new HttpError(400, "knowledge_synonym_id_invalid", "The search synonym identifier is invalid.");
  const result = await database.prepare("DELETE FROM support_knowledge_search_synonyms WHERE synonym_id=?").bind(synonymId).run();
  if (!result.success) throw new HttpError(503, "knowledge_synonym_delete_failed", "The search synonym rule could not be deleted.");
  if ((result.meta.changes ?? 0) === 0) throw new HttpError(404, "knowledge_synonym_not_found", "The search synonym rule was not found.");
}

export async function expandKnowledgeSearchTerms(database: D1Database, normalizedQuery: string, baseTerms: string[]): Promise<string[]> {
  if (!baseTerms.length) return [];
  const result = await database.prepare(
    "SELECT normalized_term AS canonicalTerm,synonyms_json AS synonymsJson FROM support_knowledge_search_synonyms WHERE status='active' LIMIT 500",
  ).all<{ canonicalTerm: string; synonymsJson: string }>();
  if (!result.success) throw new HttpError(503, "knowledge_synonyms_unavailable", "Search synonym rules are temporarily unavailable.");
  const padded = " " + normalizedQuery + " ";
  const expanded = new Set(baseTerms);
  for (const row of result.results) {
    let aliases: unknown;
    try { aliases = JSON.parse(row.synonymsJson); } catch { aliases = []; }
    const phrases = [row.canonicalTerm, ...(Array.isArray(aliases) ? aliases.filter((item): item is string => typeof item === "string") : [])]
      .map(value => value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " "));
    const matched = phrases.some(phrase => phrase && padded.includes(" " + phrase + " "));
    if (matched) for (const phrase of phrases) for (const token of phrase.split(" ")) if (token.length >= 2) expanded.add(token);
  }
  return [...expanded].slice(0, 16);
}
