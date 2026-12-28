export interface Lane {
  id: string;
  name: string;
  color: string;
  instructions: string;
  description: string;
}

export interface CardComment {
  who: string;
  body: string;
  at: string;
  /** Image URLs or data URLs. */
  images?: string[];
}

export interface ActivityEvent {
  text: string;
  /** Display timestamp. Examples: 09:41, 2d, now. */
  at: string;
}

export type SessionStatus = "running" | "awaiting" | "unread";

export interface SessionLink {
  harness: string;
  deviceId: string;
  sessionId: string;
  title: string;
}

export interface Card {
  id: string;
  number: number;
  title: string;
  lane: string;
  desc: string;
  session: SessionLink | null;
  status?: SessionStatus;
  at: string;
  comments: CardComment[];
  activity: ActivityEvent[];
}

export interface Board {
  id: string;
  name: string;
  prefix: string;
  updated: string;
  lanes: Lane[];
  cards: Card[];
  noticeTemplate: string;
  reminderTurns: number;
}

export interface BoardSummary {
  id: string;
  name: string;
  prefix: string;
  updated: string;
  cardCount: number;
}
