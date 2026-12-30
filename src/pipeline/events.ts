import { EventEmitter } from 'node:events';

/**
 * In-process event bus for live pipeline progress (streamed to the browser
 * over Server-Sent Events). Step state is additionally persisted in SQLite
 * so a page reload can always rebuild the full picture.
 */

export type ReviewEvent =
  | { type: 'step'; reviewId: string; stepNo: number; name: string; status: string; summary?: string; detail?: any }
  | { type: 'log'; reviewId: string; message: string; at: string }
  | { type: 'status'; reviewId: string; status: string }
  | { type: 'done'; reviewId: string; status: string };

class ReviewBus extends EventEmitter {
  publish(event: ReviewEvent): void {
    this.emit(event.reviewId, event);
  }
}

export const reviewBus = new ReviewBus();
reviewBus.setMaxListeners(100);

export const publishLog = (reviewId: string, message: string): void =>
  reviewBus.publish({ type: 'log', reviewId, message, at: new Date().toISOString() });

export const publishStatus = (reviewId: string, status: string): void =>
  reviewBus.publish({ type: 'status', reviewId, status });
