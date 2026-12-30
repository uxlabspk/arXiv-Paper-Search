import {
  createReview,
  getReview,
  setReviewStatus,
  initSteps,
  updateStep,
  getSteps,
  now,
} from '../db/database';
import { reviewBus, publishLog, publishStatus } from './events';
import { STEP_DEFS, ReviewConfig, StepContext, DEFAULT_CONFIG } from './types';
import { understandStep } from './steps/1-understand';
import { discoverStep } from './steps/2-discover';
import { dedupStep } from './steps/3-dedup';
import { screenStep } from './steps/4-screen';
import { fulltextStep } from './steps/5-fulltext';
import { evidenceStep } from './steps/6-evidence';
import { synthesiseStep } from './steps/7-synthesise';
import { reviewStep } from './steps/8-review';
import { verifyStep } from './steps/9-verify';

/**
 * Pipeline orchestrator: runs the 9 review steps sequentially for a review,
 * persisting step status/details to SQLite and publishing live events.
 */

const STEPS = [
  understandStep,
  discoverStep,
  dedupStep,
  screenStep,
  fulltextStep,
  evidenceStep,
  synthesiseStep,
  reviewStep,
  verifyStep,
];

/** Guard so a review can only be started once at a time. */
const running = new Set<string>();

export const isRunning = (reviewId: string): boolean => running.has(reviewId);

export interface NewReviewOptions {
  question: string;
  config?: Partial<ReviewConfig>;
}

export const startReview = async ({ question, config = {} }: NewReviewOptions): Promise<string> => {
  const id = 'rev_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const merged: ReviewConfig = { ...DEFAULT_CONFIG, ...config };

  createReview(id, question, merged);
  initSteps(
    id,
    STEP_DEFS.map(s => ({ no: s.no, name: s.name }))
  );

  // Fire and forget — the browser follows progress over SSE.
  void runPipeline(id);
  return id;
};

export const runPipeline = async (reviewId: string): Promise<void> => {
  if (running.has(reviewId)) return;
  const review = getReview(reviewId);
  if (!review) return;

  running.add(reviewId);
  const config: ReviewConfig = { ...DEFAULT_CONFIG, ...JSON.parse(review.config || '{}') };
  const question = review.question;

  const state: Record<string, any> = {};
  const ctx: StepContext = {
    reviewId,
    question,
    config,
    state,
    log: (message: string) => publishLog(reviewId, message),
  };

  setReviewStatus(reviewId, 'running');
  publishStatus(reviewId, 'running');
  publishLog(reviewId, `Review started: "${question}"`);

  try {
    for (const step of STEPS) {
      const stepInfo = STEP_DEFS.find(s => s.no === step.no)!;
      updateStep(reviewId, step.no, { status: 'running', started_at: now() });
      reviewBus.publish({
        type: 'step',
        reviewId,
        stepNo: step.no,
        name: stepInfo.name,
        status: 'running',
      });
      publishLog(reviewId, `Step ${step.no}/9 — ${stepInfo.name}`);

      try {
        const { summary, detail } = await step.run(ctx);
        updateStep(reviewId, step.no, {
          status: 'done',
          summary,
          detail: JSON.stringify(detail ?? {}),
          finished_at: now(),
        });
        reviewBus.publish({
          type: 'step',
          reviewId,
          stepNo: step.no,
          name: stepInfo.name,
          status: 'done',
          summary,
          detail,
        });
        publishLog(reviewId, `Step ${step.no} complete — ${summary}`);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        updateStep(reviewId, step.no, {
          status: 'failed',
          summary: message,
          finished_at: now(),
        });
        reviewBus.publish({
          type: 'step',
          reviewId,
          stepNo: step.no,
          name: stepInfo.name,
          status: 'failed',
          summary: message,
        });
        publishLog(reviewId, `Step ${step.no} FAILED — ${message}`);
        throw err;
      }
    }

    setReviewStatus(reviewId, 'completed');
    publishStatus(reviewId, 'completed');
    publishLog(reviewId, 'Review completed.');
    reviewBus.publish({ type: 'done', reviewId, status: 'completed' });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    setReviewStatus(reviewId, 'failed', message);
    publishStatus(reviewId, 'failed');
    publishLog(reviewId, `Review failed — ${message}`);
    reviewBus.publish({ type: 'done', reviewId, status: 'failed' });
  } finally {
    running.delete(reviewId);
  }
};

export const getStepState = (reviewId: string) => getSteps(reviewId);
