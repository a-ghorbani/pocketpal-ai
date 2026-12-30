import type {Note} from '../../store/NotesStore';
import type {TalentEngine, TalentResult, ToolDefinition} from './types';

/** What the note talents need from storage; keeps the engines store-free. */
export interface NotesAccess {
  load(): Promise<void>;
  getNotes(): Note[];
  add(text: string): Promise<Note>;
  remove(id: number): Promise<Note | undefined>;
}

const MAX_NOTE_LENGTH = 2000;
const MAX_RESULTS = 12;
const MAX_RESULT_CHARS = 3000;
/** About 300 tokens, so the notes fit beside a chat in a small window. */
const MAX_PROMPT_CHARS = 1200;

const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

const STEM = 4;

/** "parking" finds "parked": words match on their first four letters. */
const related = (a: string, b: string): boolean =>
  a === b ||
  (a.length >= STEM &&
    b.length >= STEM &&
    a.slice(0, STEM) === b.slice(0, STEM));

/** Best matches first, then newest; unmatched notes still follow. */
export const rankNotes = (notes: Note[], query: string): Note[] => {
  const wanted = words(query);
  const score = (note: Note) => {
    const present = words(note.text);
    return wanted.filter(w => present.some(p => related(w, p))).length;
  };
  return notes
    .map(note => ({note, score: score(note)}))
    .sort((a, b) => b.score - a.score || b.note.id - a.note.id)
    .map(({note}) => note);
};

const failure = (tool: string, error: unknown): TalentResult => {
  const errorMessage = error instanceof Error ? error.message : String(error);
  return {
    type: 'error',
    summary: `${tool}: failed. Tell the user it did not work.`,
    errorMessage,
  };
};

const day = (time: number): string => {
  const date = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

/** One line per note, in the given order, until the limits are reached. */
const noteLines = (notes: Note[], maxChars: number): string[] => {
  const lines: string[] = [];
  let length = 0;
  for (const note of notes.slice(0, MAX_RESULTS)) {
    const line = `${note.id}. (${day(note.createdAt)}) ${note.text}`;
    if (lines.length && length + line.length > maxChars) {
      break;
    }
    lines.push(line);
    length += line.length;
  }
  return lines;
};

const definition = (
  name: string,
  description: string,
  properties: Record<string, any>,
  required: string[],
): ToolDefinition => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: {type: 'object', properties, required},
  },
});

export class SaveNoteEngine implements TalentEngine {
  readonly name = 'save_note';

  constructor(private readonly notes: NotesAccess) {}

  async execute(args: Record<string, any>): Promise<TalentResult> {
    const text = typeof args.text === 'string' ? args.text.trim() : '';
    if (!text) {
      return {
        type: 'error',
        summary: 'save_note: "text" is required',
        errorMessage:
          'text argument is required and must be a non-empty string',
      };
    }
    try {
      const note = await this.notes.add(text.slice(0, MAX_NOTE_LENGTH));
      return {type: 'text', summary: `Saved note ${note.id}: ${note.text}`};
    } catch (error) {
      return failure(this.name, error);
    }
  }

  systemPromptFragment(): string {
    return (
      'You have a private notebook on this device that lasts across chats. ' +
      'When the user asks you to remember something, call save_note.'
    );
  }

  toToolDefinition(): ToolDefinition {
    return definition(
      this.name,
      'Save a note that lasts across chats. Use it when the user asks you to remember or write down something.',
      {
        text: {
          type: 'string',
          description:
            'The note, as one self-contained sentence, e.g. "The car is parked in spot B14."',
        },
      },
      ['text'],
    );
  }
}

export class SearchNotesEngine implements TalentEngine {
  readonly name = 'search_notes';

  constructor(private readonly notes: NotesAccess) {}

  async execute(args: Record<string, any>): Promise<TalentResult> {
    try {
      await this.notes.load();
      const all = this.notes.getNotes();
      if (!all.length) {
        return {type: 'text', summary: 'There are no saved notes yet.'};
      }
      const query = typeof args.query === 'string' ? args.query : '';
      const lines = noteLines(rankNotes(all, query), MAX_RESULT_CHARS);
      return {
        type: 'text',
        summary: `Showing ${lines.length} of ${all.length} notes, closest first. Some may be unrelated.\n${lines.join('\n')}`,
      };
    } catch (error) {
      return failure(this.name, error);
    }
  }

  /**
   * Small models often answer "I have no notes" without searching, so the
   * newest notes are in the prompt and the tool is only needed for the rest.
   */
  systemPromptFragment(): string {
    const all = this.notes.getNotes();
    if (!all.length) {
      return (
        'When the user asks about something they may have told you before, ' +
        'call search_notes before saying you do not know.'
      );
    }
    const lines = noteLines(rankNotes(all, ''), MAX_PROMPT_CHARS);
    const rest =
      lines.length < all.length
        ? `\nThese are the newest ${lines.length} of ${all.length}. Call search_notes to look through the others.`
        : '';
    return `Notes the user asked you to keep, as "id. (date) note". Use them to answer:\n${lines.join('\n')}${rest}`;
  }

  toToolDefinition(): ToolDefinition {
    return definition(
      this.name,
      'Look through the saved notes. Use it for questions about the user, their things or their plans.',
      {
        query: {
          type: 'string',
          description: 'A few keywords. Leave empty to list the newest notes.',
        },
      },
      [],
    );
  }
}

export class DeleteNoteEngine implements TalentEngine {
  readonly name = 'delete_note';

  constructor(private readonly notes: NotesAccess) {}

  async execute(args: Record<string, any>): Promise<TalentResult> {
    const id = Number(args.id);
    if (!Number.isInteger(id)) {
      return {
        type: 'error',
        summary:
          'delete_note: "id" must be the number shown by search_notes. Call search_notes first.',
        errorMessage: 'id argument is required and must be an integer',
      };
    }
    try {
      const note = await this.notes.remove(id);
      return {
        type: 'text',
        summary: note
          ? `Deleted note ${id}: ${note.text}`
          : `There is no note ${id}. Nothing was deleted.`,
      };
    } catch (error) {
      return failure(this.name, error);
    }
  }

  toToolDefinition(): ToolDefinition {
    return definition(
      this.name,
      'Delete one saved note. Only use it when the user asks to forget or delete something. Call search_notes first to get its number.',
      {id: {type: 'integer', description: 'The number of the note'}},
      ['id'],
    );
  }
}
