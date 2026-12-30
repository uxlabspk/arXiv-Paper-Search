import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

/**
 * SQLite persistence (native node:sqlite, zero native dependencies).
 * Stores reviews, pipeline steps, papers and per-review artefacts.
 */

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'reviews.db');

let db: DatabaseSync | null = null;

export const getDB = (): DatabaseSync => {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS reviews (
  id            TEXT PRIMARY KEY,
  question      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  config        TEXT NOT NULL DEFAULT '{}',
  report_md     TEXT,
  error         TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS review_steps (
  review_id   TEXT NOT NULL,
  step_no     INTEGER NOT NULL,
  name        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  summary     TEXT DEFAULT '',
  detail      TEXT DEFAULT '{}',
  started_at  TEXT,
  finished_at TEXT,
  PRIMARY KEY (review_id, step_no),
  FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS papers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  review_id       TEXT NOT NULL,
  doi             TEXT,
  arxiv_id        TEXT,
  openalex_id     TEXT,
  s2_id           TEXT,
  pmid            TEXT,
  dblp_key        TEXT,
  title           TEXT NOT NULL,
  title_norm      TEXT NOT NULL,
  authors         TEXT DEFAULT '',
  abstract        TEXT DEFAULT '',
  year            INTEGER,
  published       TEXT,
  url             TEXT,
  pdf_url         TEXT,
  venue           TEXT,
  is_oa           INTEGER DEFAULT 0,
  sources         TEXT DEFAULT '[]',
  meta            TEXT DEFAULT '{}',
  dedup_key       TEXT,
  duplicate_of    INTEGER,
  relevance_score REAL DEFAULT 0,
  decision        TEXT DEFAULT 'pending',
  reason          TEXT,
  fulltext_status TEXT DEFAULT 'not_attempted',
  fulltext_path   TEXT,
  fulltext_chars  INTEGER DEFAULT 0,
  fulltext_source TEXT,
  evidence        TEXT,
  theme           TEXT,
  verification    TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_papers_review ON papers(review_id);
CREATE INDEX IF NOT EXISTS idx_papers_decision ON papers(review_id, decision);

CREATE TABLE IF NOT EXISTS synthesis (
  review_id TEXT PRIMARY KEY,
  data      TEXT NOT NULL,
  FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
);
`;

/* ----------------------------- Reviews ----------------------------- */

export interface ReviewRow {
  id: string;
  question: string;
  status: string;
  config: string;
  report_md: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface StepRow {
  review_id: string;
  step_no: number;
  name: string;
  status: string;
  summary: string;
  detail: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface PaperRow {
  id: number;
  review_id: string;
  doi: string | null;
  arxiv_id: string | null;
  openalex_id: string | null;
  s2_id: string | null;
  pmid: string | null;
  dblp_key: string | null;
  title: string;
  title_norm: string;
  authors: string;
  abstract: string;
  year: number | null;
  published: string | null;
  url: string | null;
  pdf_url: string | null;
  venue: string | null;
  is_oa: number;
  sources: string;
  meta: string;
  dedup_key: string | null;
  duplicate_of: number | null;
  relevance_score: number | null;
  decision: string;
  reason: string | null;
  fulltext_status: string;
  fulltext_path: string | null;
  fulltext_chars: number | null;
  fulltext_source: string | null;
  evidence: string | null;
  theme: string | null;
  verification: string | null;
  created_at: string;
}

export const now = () => new Date().toISOString();

export const createReview = (id: string, question: string, config: object): void => {
  getDB()
    .prepare(
      `INSERT INTO reviews (id, question, status, config, created_at, updated_at)
       VALUES (?, ?, 'pending', ?, ?, ?)`
    )
    .run(id, question, JSON.stringify(config), now(), now());
};

export const getReview = (id: string): ReviewRow | undefined =>
  getDB().prepare('SELECT * FROM reviews WHERE id = ?').get(id) as ReviewRow | undefined;

export const listReviews = (): ReviewRow[] =>
  getDB().prepare('SELECT * FROM reviews ORDER BY created_at DESC').all() as unknown as ReviewRow[];

export const setReviewStatus = (id: string, status: string, error?: string | null): void => {
  getDB()
    .prepare('UPDATE reviews SET status = ?, error = ?, updated_at = ? WHERE id = ?')
    .run(status, error ?? null, now(), id);
};

export const setReport = (id: string, md: string): void => {
  getDB()
    .prepare('UPDATE reviews SET report_md = ?, updated_at = ? WHERE id = ?')
    .run(md, now(), id);
};

/* ----------------------------- Steps ----------------------------- */

export const initSteps = (reviewId: string, steps: { no: number; name: string }[]): void => {
  const stmt = getDB().prepare(
    `INSERT OR IGNORE INTO review_steps (review_id, step_no, name, status, detail)
     VALUES (?, ?, ?, 'pending', '{}')`
  );
  for (const s of steps) stmt.run(reviewId, s.no, s.name);
};

export const updateStep = (
  reviewId: string,
  stepNo: number,
  patch: Partial<Pick<StepRow, 'status' | 'summary' | 'detail' | 'started_at' | 'finished_at'>>
): void => {
  const fields = Object.keys(patch);
  if (fields.length === 0) return;
  const set = fields.map(f => `${f} = ?`).join(', ');
  getDB()
    .prepare(`UPDATE review_steps SET ${set} WHERE review_id = ? AND step_no = ?`)
    .run(...fields.map(f => (patch as any)[f]), reviewId, stepNo);
};

export const getSteps = (reviewId: string): StepRow[] =>
  getDB()
    .prepare('SELECT * FROM review_steps WHERE review_id = ? ORDER BY step_no')
    .all(reviewId) as unknown as StepRow[];

/* ----------------------------- Papers ----------------------------- */

export interface NewPaper {
  review_id: string;
  doi?: string | null;
  arxiv_id?: string | null;
  openalex_id?: string | null;
  s2_id?: string | null;
  pmid?: string | null;
  dblp_key?: string | null;
  title: string;
  title_norm: string;
  authors?: string;
  abstract?: string;
  year?: number | null;
  published?: string | null;
  url?: string | null;
  pdf_url?: string | null;
  venue?: string | null;
  is_oa?: number;
  sources: string[];
  meta?: Record<string, any>;
}

export const insertPaper = (p: NewPaper): number => {
  const res = getDB()
    .prepare(
      `INSERT INTO papers
        (review_id, doi, arxiv_id, openalex_id, s2_id, pmid, dblp_key, title, title_norm,
         authors, abstract, year, published, url, pdf_url, venue, is_oa, sources, meta, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      p.review_id,
      p.doi ?? null,
      p.arxiv_id ?? null,
      p.openalex_id ?? null,
      p.s2_id ?? null,
      p.pmid ?? null,
      p.dblp_key ?? null,
      p.title,
      p.title_norm,
      p.authors ?? '',
      p.abstract ?? '',
      p.year ?? null,
      p.published ?? null,
      p.url ?? null,
      p.pdf_url ?? null,
      p.venue ?? null,
      p.is_oa ?? 0,
      JSON.stringify(p.sources ?? []),
      JSON.stringify(p.meta ?? {}),
      now()
    );
  return Number(res.lastInsertRowid);
};

export const getPapers = (reviewId: string, decision?: string): PaperRow[] => {
  const sql = decision
    ? 'SELECT * FROM papers WHERE review_id = ? AND decision = ? ORDER BY relevance_score DESC, id ASC'
    : 'SELECT * FROM papers WHERE review_id = ? ORDER BY id ASC';
  const args = decision ? [reviewId, decision] : [reviewId];
  return getDB().prepare(sql).all(...args) as unknown as PaperRow[];
};

export const updatePaper = (id: number, patch: Record<string, any>): void => {
  const fields = Object.keys(patch);
  if (fields.length === 0) return;
  const set = fields.map(f => `${f} = ?`).join(', ');
  getDB()
    .prepare(`UPDATE papers SET ${set} WHERE id = ?`)
    .run(...fields.map(f => (patch as any)[f]), id);
};

export const updatePapersBulk = (patches: { id: number; patch: Record<string, any> }[]): void => {
  const dbi = getDB();
  dbi.exec('BEGIN');
  try {
    for (const { id, patch } of patches) updatePaper(id, patch);
    dbi.exec('COMMIT');
  } catch (e) {
    dbi.exec('ROLLBACK');
    throw e;
  }
};

/* --------------------------- Synthesis --------------------------- */

export const setSynthesis = (reviewId: string, data: object): void => {
  getDB()
    .prepare(
      `INSERT INTO synthesis (review_id, data) VALUES (?, ?)
       ON CONFLICT(review_id) DO UPDATE SET data = excluded.data`
    )
    .run(reviewId, JSON.stringify(data));
};

export const getSynthesis = (reviewId: string): any | null => {
  const row = getDB().prepare('SELECT data FROM synthesis WHERE review_id = ?').get(reviewId) as
    | { data: string }
    | undefined;
  return row ? JSON.parse(row.data) : null;
};

/** Ensure the full-text directory for a review exists and return it. */
export const fulltextDir = (reviewId: string): string => {
  const dir = path.join(DATA_DIR, 'fulltext', reviewId);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
