// The lesson book: every lesson card the player has earned, kept in this
// browser (localStorage). It is a per-player convenience: reading or
// writing it may fail (a private window, blocked storage), so every access
// is guarded and the game works without it. Pure helpers, tested; the
// store at the bottom holds the book for the UI.
import { create } from "zustand";
import type { Lesson } from "../../worker-api";

/** A lesson in the book, with where it was earned. */
export interface BookEntry {
  readonly lesson: Lesson;
  /** The level's title. */
  readonly level: string;
  readonly won: boolean;
  /** When it was first earned, ISO date (YYYY-MM-DD). */
  readonly earned: string;
}

export const BOOK_KEY = "uptown.lessonBook.v1";

/**
 * The book with an entry added: a lesson already in the book keeps its
 * place and first date (a win upgrades it); a new one goes at the end.
 */
export function addLesson(
  book: readonly BookEntry[],
  entry: BookEntry,
): BookEntry[] {
  const i = book.findIndex((e) => e.lesson.id === entry.lesson.id);
  if (i < 0) return [...book, entry];
  const old = book[i]!;
  const merged: BookEntry = {
    ...entry,
    earned: old.earned,
    won: old.won || entry.won,
  };
  return book.map((e, j) => (j === i ? merged : e));
}

const isEntry = (x: unknown): x is BookEntry => {
  if (typeof x !== "object" || x === null) return false;
  const e = x as Record<string, unknown>;
  const l = e["lesson"] as Record<string, unknown> | undefined;
  return (
    typeof l === "object" &&
    l !== null &&
    typeof l["id"] === "string" &&
    typeof l["concept"] === "string" &&
    typeof l["title"] === "string" &&
    Array.isArray(l["body"]) &&
    typeof l["source"] === "string" &&
    typeof e["level"] === "string" &&
    typeof e["won"] === "boolean" &&
    typeof e["earned"] === "string"
  );
};

/** The book from stored text; anything unreadable is dropped, never thrown. */
export function parseBook(text: string | null): BookEntry[] {
  if (text === null) return [];
  try {
    const data: unknown = JSON.parse(text);
    return Array.isArray(data) ? data.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/** Where the book is kept; absent or throwing storage reads as empty. */
export interface BookStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): BookStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadBook(
  storage: BookStorage | null = defaultStorage(),
): BookEntry[] {
  try {
    return parseBook(storage?.getItem(BOOK_KEY) ?? null);
  } catch {
    return [];
  }
}

/** Saves the book; returns whether it could. */
export function saveBook(
  book: readonly BookEntry[],
  storage: BookStorage | null = defaultStorage(),
): boolean {
  try {
    if (storage === null) return false;
    storage.setItem(BOOK_KEY, JSON.stringify(book));
    return true;
  } catch {
    return false;
  }
}

interface BookState {
  readonly entries: readonly BookEntry[];
}

export const useBook = create<BookState>()(() => ({ entries: loadBook() }));

/** Adds a lesson to the book and keeps it. */
export function earnLesson(entry: BookEntry): void {
  const entries = addLesson(useBook.getState().entries, entry);
  useBook.setState({ entries });
  saveBook(entries);
}
