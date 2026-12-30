import AsyncStorage from '@react-native-async-storage/async-storage';

import {notesStore} from '../../../store/NotesStore';
import {
  DeleteNoteEngine,
  NotesAccess,
  SaveNoteEngine,
  SearchNotesEngine,
} from '../NoteEngines';

jest.mock('@react-native-async-storage/async-storage', () => {
  const disk = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (key: string) => disk.get(key) ?? null),
      setItem: jest.fn(async (key: string, value: string) => {
        disk.set(key, value);
      }),
    },
  };
});

const access: NotesAccess = {
  load: () => notesStore.load(),
  getNotes: () => notesStore.notes,
  add: text => notesStore.add(text),
  remove: id => notesStore.remove(id),
};
const save = new SaveNoteEngine(access);
const search = new SearchNotesEngine(access);
const forget = new DeleteNoteEngine(access);

describe('note talents', () => {
  beforeEach(async () => {
    for (const note of [...notesStore.notes]) {
      await notesStore.remove(note.id);
    }
  });

  it('finds a saved note by a related word', async () => {
    await save.execute({text: 'The car is parked in spot B14.'});
    await save.execute({text: 'Likes oat milk.'});

    const {summary} = await search.execute({query: 'parking location'});

    expect(summary.split('\n')[1]).toContain('B14');
  });

  it('lists the newest notes when there is no query', async () => {
    await save.execute({text: 'first'});
    await save.execute({text: 'second'});

    const {summary} = await search.execute({});

    expect(summary.split('\n')[1]).toContain('second');
  });

  it('writes the note to storage before saying it is saved', async () => {
    await save.execute({text: 'keep me'});

    const stored = await AsyncStorage.getItem('NotesStore.notes');

    expect(JSON.parse(stored!)[0].text).toBe('keep me');
  });

  it('reports a failed write and does not keep the note', async () => {
    (AsyncStorage.setItem as jest.Mock).mockRejectedValueOnce(
      new Error('disk full'),
    );

    const result = await save.execute({text: 'lost'});

    expect(result.type).toBe('error');
    expect(notesStore.notes).toEqual([]);
  });

  it('keeps both notes when two saves run together', async () => {
    await Promise.all([save.execute({text: 'a'}), save.execute({text: 'b'})]);

    const stored = JSON.parse(
      (await AsyncStorage.getItem('NotesStore.notes'))!,
    );

    expect(stored.map((n: {text: string}) => n.text)).toEqual(['a', 'b']);
    expect(new Set(stored.map((n: {id: number}) => n.id)).size).toBe(2);
  });

  it('deletes only the note asked for', async () => {
    await save.execute({text: 'stay'});
    await save.execute({text: 'go'});
    const id = notesStore.notes[1].id;

    await forget.execute({id});

    expect(notesStore.notes.map(n => n.text)).toEqual(['stay']);
    expect((await forget.execute({id})).summary).toContain('Nothing');
  });

  it.each([{}, {text: ''}, {text: 3}])('refuses to save %p', async args => {
    expect((await save.execute(args)).type).toBe('error');
  });

  it('says so when there are no notes', async () => {
    expect((await search.execute({query: 'x'})).summary).toContain('no saved');
  });

  it('puts saved notes in the prompt, so a model that skips the search still knows them', async () => {
    expect(search.systemPromptFragment()).toContain('call search_notes');
    await save.execute({text: 'The car is on level 3.'});
    const fragment = search.systemPromptFragment();
    expect(fragment).toMatch(
      /\d+\. \(\d{4}-\d{2}-\d{2}\) The car is on level 3\./,
    );
    expect(fragment).not.toContain('search_notes');
  });

  it('keeps the prompt short and points to the search for older notes', async () => {
    for (let i = 0; i < 20; i++) {
      await save.execute({text: `note ${i} ${'x'.repeat(150)}`});
    }
    const fragment = search.systemPromptFragment();
    expect(fragment.length).toBeLessThan(1500);
    expect(fragment).toContain('note 19 ');
    expect(fragment).not.toContain('note 0 ');
    expect(fragment).toContain('of 20. Call search_notes');
  });
});
