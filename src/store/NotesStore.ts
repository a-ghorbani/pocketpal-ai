import {makeAutoObservable, runInAction} from 'mobx';
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface Note {
  id: number;
  text: string;
  createdAt: number;
}

const STORAGE_KEY = 'NotesStore.notes';

const isNote = (value: any): value is Note =>
  Number.isInteger(value?.id) &&
  typeof value?.text === 'string' &&
  typeof value?.createdAt === 'number';

/** Notes the model keeps for the user. They live on this device only. */
class NotesStore {
  notes: Note[] = [];
  private hydration: Promise<void> | undefined;
  private writes: Promise<unknown> = Promise.resolve();

  constructor() {
    makeAutoObservable(this);
  }

  /** Every tool call awaits this, so a call right after launch sees old notes. */
  load(): Promise<void> {
    this.hydration ??= this.hydrate().catch(error => {
      this.hydration = undefined;
      throw error;
    });
    return this.hydration;
  }

  private async hydrate() {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    runInAction(() => {
      this.notes = Array.isArray(parsed) ? parsed.filter(isNote) : [];
    });
  }

  async add(text: string): Promise<Note> {
    await this.load();
    const id = Math.max(0, ...this.notes.map(note => note.id)) + 1;
    const note: Note = {id, text, createdAt: Date.now()};
    await this.commit([...this.notes, note]);
    return note;
  }

  async remove(id: number): Promise<Note | undefined> {
    await this.load();
    const note = this.notes.find(candidate => candidate.id === id);
    if (note) {
      await this.commit(this.notes.filter(candidate => candidate.id !== id));
    }
    return note;
  }

  /** Resolves once the notes are on disk, so "saved" is only said when true. */
  private async commit(next: Note[]) {
    const previous = this.notes;
    runInAction(() => {
      this.notes = next;
    });
    const current = this.notes;
    const write = this.writes.then(() =>
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next)),
    );
    this.writes = write.catch(() => undefined);
    try {
      await write;
    } catch (error) {
      runInAction(() => {
        // A later change already includes this one; leave it.
        if (this.notes === current) {
          this.notes = previous;
        }
      });
      throw error;
    }
  }
}

export const notesStore = new NotesStore();
