jest.unmock('../../../store');
jest.unmock('../../../services/downloads');
jest.unmock('../../../hooks/useMemoryCheck');
import React from 'react';
import {Alert, Platform} from 'react-native';

import {observable, runInAction} from 'mobx';
import {IconButton, Switch} from 'react-native-paper';
import DeviceInfo from 'react-native-device-info';
import * as RNFS from '@dr.pogodin/react-native-fs';
import {act, fireEvent, waitFor} from '@testing-library/react-native';

import {render} from '../../../../jest/test-utils';
import hfGemma4DraftRepo from '../../../../jest/fixtures/hfGemma4DraftRepo.json';

import {hfStore, modelStore} from '../../../store';
import {l10n} from '../../../locales';
import {checkNow} from '../../../services/memory';
import NativeDownloadModule from '../../../specs/NativeDownloadModule';
import {ModelCard} from '../../../screens/ModelsScreen/ModelCard';
import {ModelFileCard} from '../../../screens/ModelsScreen/HFModelSearch/DetailsView/ModelFileCard';
import {
  formatBytes,
  getModelSizeString,
  hasEnoughSpace,
  hfAsModel,
} from '../../../utils';
import {
  createSiblingsFromFileDetails,
  processHFSearchResults,
} from '../../../utils/hf';
import {downloadModel} from '../../../utils/downloadModel';
import type {HuggingFaceModel, Model} from '../../../utils/types';

// Store actions are read-only unless the store is built with this off.
jest.mock('mobx', () => {
  const mobx = jest.requireActual('mobx');
  mobx.configure({safeDescriptors: false});
  return mobx;
});
jest.mock('../../../specs/NativeDownloadModule', () => ({
  __esModule: true,
  default: {
    startDownload: jest.fn(),
    cancelDownload: jest.fn(),
    getActiveDownloads: jest.fn().mockResolvedValue([]),
    addListener: jest.fn(),
    removeListeners: jest.fn(),
  },
}));
jest.mock('../../../utils/androidPermission', () => ({
  ensureNotificationPermission: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../utils/deviceCapabilities', () => ({
  ...jest.requireActual('../../../utils/deviceCapabilities'),
  isHighEndDevice: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../../services/deviceRules/rules', () => ({
  fetchRules: jest.fn().mockResolvedValue(null),
}));
// The real bottom sheet modal unmounts its content when it closes; the global
// mock keeps it mounted.
jest.mock('../../Sheet', () => {
  const {View} = require('react-native');
  const Sheet = ({isVisible, children}: any) =>
    isVisible ? <View>{children}</View> : null;
  Sheet.ScrollView = View;
  Sheet.Actions = View;
  return {Sheet};
});

const {need, proposeChat} = jest.requireActual('../../../services/memory');

const {model: repo, tree} = hfGemma4DraftRepo['ggml-org/gemma-4-E2B-it-GGUF'];
const [searchResult] = processHFSearchResults([
  repo as unknown as HuggingFaceModel,
]);
const sized: HuggingFaceModel = {
  ...searchResult,
  siblings: createSiblingsFromFileDetails(searchResult.id, tree),
};
const TEXT = 'gemma-4-E2B-it-Q4_0.gguf';
const OTHER_TEXT = 'gemma-4-E2B-it-Q8_0.gguf';
const DRAFT = 'mtp-gemma-4-E2B-it-Q8_0.gguf';
const id = `${sized.id}/${TEXT}`;
const sizeOf = (name: string) => tree.find(f => f.path === name)!.size;
const T = sizeOf(TEXT);
const projectors = sized.siblings
  .filter(s => s.rfilename.startsWith('mmproj'))
  .map(s => hfAsModel(sized, s));
// Every projector is tried in turn, so no test needs to know which one is the
// automatic pick.
const each = projectors.map(p => [p.filename!, p] as const);
const smallest = Math.min(...projectors.map(p => p.size));

const record = () => modelStore.models.find(m => m.id === id)!;
const store = async (projectorId: string, vision = true) => {
  await modelStore.addHFModel(sized, file(sized, TEXT));
  runInAction(() => {
    record().defaultProjectionModel = projectorId;
    record().visionEnabled = vision;
  });
};
const file = (hfModel: HuggingFaceModel, name: string) =>
  hfModel.siblings.find(s => s.rfilename === name)!;
const settle = (ms = 50) =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, ms));
  });

let free = 0;
let onDisk: string[] = [];
let started: string[] = [];

/** Opens the repo the way HF search does: unsized results, then the tree. */
const openInSearch = async () => {
  runInAction(() => {
    hfStore.models = [{...searchResult}];
  });
  await hfStore.fetchModelFileDetails(searchResult.id);
  return {...hfStore.getModelById(searchResult.id)!};
};
const renderFileCard = (hfModel: HuggingFaceModel, name = TEXT) => {
  const view = render(
    <ModelFileCard hfModel={hfModel} modelFile={file(hfModel, name)} />,
  );
  return {
    ...view,
    canDownload: () =>
      !view.getByTestId('download-button').props.accessibilityState?.disabled,
  };
};
const renderModelCard = () => {
  const view = render(<ModelCard model={record()} />, {
    withBottomSheetProvider: true,
    withNavigation: true,
  });
  return {
    ...view,
    canDownload: () =>
      !view.getByTestId('download-button').props.accessibilityState?.disabled,
  };
};

const downloadFromSheet = async (projectorName: string, vision = true) => {
  const view = renderFileCard(sized);
  fireEvent.press(view.getByText(/vision/i));
  if (vision) {
    const option = view
      .getAllByTestId('select-projection-model-button')
      .find(o => o.props.accessibilityLabel === projectorName)!;
    if (!option.props.accessibilityState.checked) {
      fireEvent.press(option);
    }
  } else {
    fireEvent(view.UNSAFE_getByType(Switch), 'valueChange', false);
  }
  await act(async () => {
    fireEvent.press(view.getByText('Download'));
    await new Promise(resolve => setTimeout(resolve, 400));
  });
  return view;
};

const originalOS = Platform.OS;

// downloadHFModel does not await checkSpaceAndDownload, so a refusal is also an
// unhandled rejection, which jest reports as a failure of its own.
const {checkSpaceAndDownload} = modelStore;
jest
  .spyOn(modelStore, 'checkSpaceAndDownload')
  .mockImplementation(modelId =>
    checkSpaceAndDownload(modelId).catch(() => {}),
  );

beforeEach(() => {
  free = Number.MAX_SAFE_INTEGER;
  onDisk = [];
  started = [];
  jest.spyOn(Alert, 'alert').mockImplementation();
  (checkNow as jest.Mock).mockImplementation(
    jest.requireActual('../../../services/memory').checkNow,
  );
  (DeviceInfo.getFreeDiskStorage as jest.Mock).mockImplementation(
    async () => free,
  );
  (DeviceInfo.getTotalMemory as jest.Mock).mockImplementation(async () => 64e9);
  (global as any).fetch = jest.fn(async () => ({
    ok: true,
    json: async () => tree,
  }));
  (RNFS.exists as jest.Mock).mockImplementation(async (path: string) =>
    onDisk.some(name => path.endsWith(`/${name}`)),
  );
  (RNFS.read as jest.Mock).mockResolvedValue('R0dVRg==');
  // Android returns once the download is scheduled; nothing is written yet.
  (NativeDownloadModule.startDownload as jest.Mock).mockImplementation(
    async (url: string) => {
      started.push(url.split('/').pop()!);
      return {downloadId: url};
    },
  );
  // iOS resolves when the whole file is on disk.
  (RNFS.downloadFile as jest.Mock).mockImplementation(({fromUrl}: any) => {
    const name = fromUrl.split('/').pop()!;
    started.push(name);
    return {
      jobId: started.length,
      promise: (async () => {
        free -= sizeOf(name);
        return {statusCode: 200, bytesWritten: sizeOf(name)};
      })(),
    };
  });
  runInAction(() => {
    modelStore.models = [];
    modelStore.downloadError = null;
    modelStore.largestSuccessfulLoad = undefined;
    modelStore.availableMemoryCeiling = 64e9;
    (modelStore as any).activeModelId = undefined;
  });
});

afterEach(() => {
  Platform.OS = originalOS;
  const {downloadManager} = require('../../../services/downloads');
  runInAction(() => {
    downloadManager.downloadJobs.clear();
    modelStore.pendingDetails.clear();
  });
});

describe('shown size', () => {
  it.each(each)('model card: text model plus stored %s', async (_n, p) => {
    await store(p.id);
    const view = renderModelCard();
    await settle();
    expect(view.queryByText(formatBytes(T + p.size))).toBeTruthy();
  });

  it('model card: the text model alone with Vision off', async () => {
    await store(projectors[0].id, false);
    const view = renderModelCard();
    await settle();
    expect(view.queryByText(formatBytes(T))).toBeTruthy();
  });

  it.each(each)('file card: text model plus stored %s', async (_n, p) => {
    await store(p.id);
    const view = renderFileCard(sized);
    await settle();
    expect(
      view.queryByText(formatBytes(T + p.size, 2, false, true)),
    ).toBeTruthy();
  });
});

describe('a file without a projector', () => {
  const textOnly = {
    ...sized,
    siblings: sized.siblings.filter(s => !s.rfilename.startsWith('mmproj')),
  };
  it.each([
    ['draft-only file', sized, DRAFT],
    ['text-only model', textOnly, TEXT],
  ])('%s: sized and downloaded alone', async (_n, hfModel, name) => {
    free = sizeOf(name);
    const view = renderFileCard(hfModel, name);
    await settle();
    expect(
      view.queryByText(formatBytes(sizeOf(name), 2, false, true)),
    ).toBeTruthy();
    expect(view.canDownload()).toBe(true);

    fireEvent.press(view.getByTestId('download-button'));
    await settle(400);
    expect(started).toEqual([name]);
    expect(modelStore.downloadError).toBeNull();
  });
});

describe('projector size source', () => {
  it('a downloaded projector that left the repo is sized and not counted as space', async () => {
    await store(projectors[0].id);
    const kept = {
      ...projectors[0],
      id: `${sized.id}/mmproj-removed.gguf`,
      filename: 'mmproj-removed.gguf',
      isDownloaded: true,
    };
    runInAction(() => {
      modelStore.models.push(kept);
      record().defaultProjectionModel = kept.id;
    });
    free = T;
    expect({
      size: getModelSizeString(record(), false),
      fits: await hasEnoughSpace(record()),
    }).toEqual({size: formatBytes(T + kept.size), fits: true});
  });

  it.each(each)("%s with an unsized record uses the repo's", async (_n, p) => {
    await store(p.id);
    runInAction(() => {
      modelStore.models.find(m => m.id === p.id)!.size = 0;
    });
    free = T + p.size - 1;
    expect({
      size: getModelSizeString(record(), false),
      fits: await hasEnoughSpace(record()),
    }).toEqual({size: formatBytes(T + p.size), fits: false});
  });

  it.each(each)(
    '%s downloaded on its own needs its own size',
    async (_n, p) => {
      free = p.size;
      const fits = await hasEnoughSpace(p);
      free = p.size - 1;
      expect([fits, await hasEnoughSpace(p)]).toEqual([true, false]);
    },
  );

  it('an unsized record on disk is not counted as space', async () => {
    await store(projectors[0].id);
    runInAction(() => {
      const projector = modelStore.models.find(m => m.id === projectors[0].id)!;
      projector.size = 0;
      projector.isDownloaded = true;
    });
    free = T;
    expect(await hasEnoughSpace(record())).toBe(true);
  });
});

describe('model without a size', () => {
  it.each([true, false])(
    'shows no size and is offered for download, Vision %s',
    async vision => {
      await store(projectors[0].id, vision);
      runInAction(() => {
        record().size = 0;
      });
      expect(getModelSizeString(record(), false)).toBe(
        l10n.en.models.modelDescription.notAvailable,
      );
      const view = renderModelCard();
      await settle();
      expect(view.canDownload()).toBe(true);
    },
  );

  it.each([undefined, NaN, 0])('does not fit with size %s', async size => {
    await store(projectors[0].id);
    runInAction(() => {
      record().size = size as number;
    });
    expect(await hasEnoughSpace(record())).toBe(false);
  });
});

describe('model card storage check', () => {
  it.each(each)('refuses when stored %s does not fit', async (_n, p) => {
    await store(p.id);
    free = T + p.size - 1;
    const view = renderModelCard();
    await settle();
    expect(view.canDownload()).toBe(false);
  });

  it.each(each)('allows when stored %s just fits', async (_n, p) => {
    await store(p.id);
    free = T + p.size;
    const view = renderModelCard();
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it('allows a text model that fits with Vision off', async () => {
    await store(projectors[0].id, false);
    free = T;
    const view = renderModelCard();
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it.each(each)('does not count %s when it is on disk', async (_n, p) => {
    await store(p.id);
    onDisk = [p.filename!];
    await modelStore.refreshDownloadStatuses();
    free = T;
    const view = renderModelCard();
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it('names the space the download needs, not the text model alone', async () => {
    await store(projectors[0].id);
    free = T;
    const view = renderModelCard();
    await settle();
    expect(view.getByTestId('storage-error-text').props.children).toContain(
      formatBytes(T + projectors[0].size),
    );
  });

  it('follows Vision turned off while the card is on screen', async () => {
    await store(projectors[0].id);
    free = T;
    const view = renderModelCard();
    await settle();
    expect(view.canDownload()).toBe(false);
    await act(async () => {
      await modelStore.setModelVisionEnabled(id, false);
    });
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it('follows a choice stored while the card is on screen', async () => {
    const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
    await store(small.id);
    free = T + small.size;
    const view = renderModelCard();
    await settle();
    const before = view.canDownload();
    act(() => modelStore.setDefaultProjectionModel(id, large.id));
    await settle();
    expect([before, view.canDownload()]).toEqual([true, false]);
  });
});

describe.each(['android', 'ios'] as const)('nearly full phone, %s', os => {
  beforeEach(() => {
    Platform.OS = os;
  });

  it.each(each)(
    'starts nothing and reports it when %s is chosen and does not fit',
    async (_n, p) => {
      free = T + p.size - 1;
      await downloadFromSheet(p.name);
      expect(record().defaultProjectionModel).toBe(p.id);
      expect({
        started,
        error: modelStore.downloadError?.code,
        for: modelStore.downloadError?.metadata?.modelId,
      }).toEqual({started: [], error: 'storage', for: id});
    },
  );

  it.each(each)('starts both when %s just fits', async (_n, p) => {
    free = T + p.size;
    await downloadFromSheet(p.name);
    expect(started).toEqual([TEXT, p.filename]);
    expect(modelStore.downloadError).toBeNull();
  });

  it('starts the text model alone with Vision off when only it fits', async () => {
    free = T;
    await downloadFromSheet('', false);
    expect(started).toEqual([TEXT]);
    expect(modelStore.downloadError).toBeNull();
  });

  it.each(each)(
    'starts the text model when %s is on disk and only it fits',
    async (_n, p) => {
      await store(p.id);
      onDisk = [p.filename!];
      await modelStore.refreshDownloadStatuses();
      free = T;
      await downloadFromSheet(p.name);
      expect(started).toEqual([TEXT]);
      expect(modelStore.downloadError).toBeNull();
    },
  );
});

describe('file card storage check', () => {
  it.each([
    ['search, first open', openInSearch],
    ['a Hub link', async () => sized],
  ])('refuses when no projector fits: %s', async (_n, open) => {
    free = T + smallest - 1;
    const view = renderFileCard(await open());
    await settle();
    expect(view.canDownload()).toBe(false);
  });

  it.each(each)('follows %s stored before it opens', async (_n, p) => {
    await store(p.id);
    free = T + p.size;
    const fits = renderFileCard(sized);
    await settle();
    expect(fits.canDownload()).toBe(true);
    fits.unmount();

    free = T + p.size - 1;
    const full = renderFileCard(sized);
    await settle();
    expect(full.canDownload()).toBe(false);
  });

  it.each(each)(
    'counts %s with Vision off, as this Download turns it on',
    async (_n, p) => {
      await store(p.id, false);
      free = T + p.size - 1;
      const view = renderFileCard(sized);
      await settle();
      expect(view.canDownload()).toBe(false);
    },
  );

  it.each(each)('does not count %s when it is on disk', async (_n, p) => {
    await store(p.id);
    onDisk = [p.filename!];
    await modelStore.refreshDownloadStatuses();
    free = T;
    const view = renderFileCard(sized);
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it('follows a choice stored while it is on screen', async () => {
    const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
    await store(small.id);
    free = T + small.size;
    const view = renderFileCard(sized);
    await settle();
    const before = view.canDownload();
    act(() => modelStore.setDefaultProjectionModel(id, large.id));
    await settle();
    expect([before, view.canDownload()]).toEqual([true, false]);
  });
});

describe('file card storage warning', () => {
  const lowStorage = l10n.en.models.modelFile.warnings.storage.shortMessage;
  const {downloadManager} = require('../../../services/downloads');
  const tick = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  const setOnDisk = (isDownloaded: boolean) =>
    act(() =>
      runInAction(() => {
        record().isDownloaded = isDownloaded;
        downloadManager.downloadJobs.clear();
      }),
    );
  /** Needs fake timers: the space runs out while the file downloads. */
  const downloadUntilFull = async () => {
    Platform.OS = 'android';
    await store(projectors[0].id);
    free = T + projectors[0].size;
    const view = renderFileCard(sized);
    await tick(100);
    fireEvent.press(view.getByTestId('download-button'));
    await tick(400);
    free = 1;
    await tick(10000);
    return view;
  };

  it('shows when the file does not fit', async () => {
    free = 1;
    const view = renderFileCard(sized);
    await settle();
    expect(view.queryByText(lowStorage)).toBeTruthy();
  });

  it('waits for the file sizes and the first answer', async () => {
    const logged = jest.spyOn(console, 'error');
    const view = renderFileCard(searchResult);
    await settle();
    expect(view.queryByText(lowStorage)).toBeNull();
    expect(view.canDownload()).toBe(false);
    expect(logged).not.toHaveBeenCalledWith(
      'Invalid model size:',
      expect.anything(),
    );
    logged.mockRestore();

    let answer: (bytes: number) => void = () => {};
    (DeviceInfo.getFreeDiskStorage as jest.Mock).mockReturnValue(
      new Promise(resolve => {
        answer = resolve;
      }),
    );
    view.rerender(
      <ModelFileCard hfModel={sized} modelFile={file(sized, TEXT)} />,
    );
    await settle();
    expect(view.queryByText(lowStorage)).toBeNull();
    await act(async () => answer(Number.MAX_SAFE_INTEGER));
    await settle();
    expect(view.canDownload()).toBe(true);
  });

  it('follows freed space, and stops checking once unmounted', async () => {
    free = 1;
    jest.useFakeTimers();
    try {
      const view = renderFileCard(sized);
      await tick(100);
      const before = view.canDownload();
      free = Number.MAX_SAFE_INTEGER;
      await tick(10000);
      expect([before, view.canDownload()]).toEqual([false, true]);

      view.unmount();
      (DeviceInfo.getFreeDiskStorage as jest.Mock).mockClear();
      await tick(30000);
      expect(DeviceInfo.getFreeDiskStorage).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not check a file on disk', async () => {
    await store(projectors[0].id);
    onDisk = [TEXT];
    await modelStore.refreshDownloadStatuses();
    (DeviceInfo.getFreeDiskStorage as jest.Mock).mockClear();
    renderFileCard(sized);
    await settle();
    expect(DeviceInfo.getFreeDiskStorage).not.toHaveBeenCalled();
  });

  it('goes once a download without Vision has started, and stays away after', async () => {
    Platform.OS = 'android';
    free = T;
    const view = await downloadFromSheet('', false);
    expect(started).toEqual([TEXT]);
    expect(view.queryByText(lowStorage)).toBeNull();

    setOnDisk(true);
    await settle();
    expect(view.queryByText(lowStorage)).toBeNull();
    expect(view.canDownload()).toBe(true);
  });

  it('is not left over from a cancelled download', async () => {
    jest.useFakeTimers();
    try {
      const view = await downloadUntilFull();
      free = Number.MAX_SAFE_INTEGER;
      fireEvent.press(view.getByTestId('cancel-button'));
      await tick(100);
      expect(view.queryByText(lowStorage)).toBeNull();
      expect(view.canDownload()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('is not left over from the download of a deleted file', async () => {
    jest.useFakeTimers();
    try {
      const view = await downloadUntilFull();
      setOnDisk(true);
      await tick(100);
      (DeviceInfo.getFreeDiskStorage as jest.Mock).mockReturnValue(
        new Promise(() => {}),
      );
      setOnDisk(false);
      await tick(100);
      expect(view.queryByText(lowStorage)).toBeNull();
      expect(view.canDownload()).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('counts a projector chosen while the file was on disk, once it is deleted', async () => {
    const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
    await store(small.id);
    setOnDisk(true);
    free = T + small.size;
    const view = renderFileCard(sized);
    await settle();
    act(() => modelStore.setDefaultProjectionModel(id, large.id));
    await settle();
    setOnDisk(false);
    await settle();
    expect(view.queryByText(lowStorage)).toBeTruthy();
    expect(view.canDownload()).toBe(false);
  });
});

describe('memory warning', () => {
  const needWith = (projector?: (typeof projectors)[number]): number =>
    need({chat: proposeChat(hfAsModel(sized, file(sized, TEXT)), {projector})})
      .needBytes;
  const memoryLine = (bytes: number) =>
    runInAction(() => {
      modelStore.availableMemoryCeiling = bytes;
    });
  const warning = (view: {queryByText: (text: string) => unknown}) =>
    Boolean(view.queryByText(l10n.en.memory.memoryTight));
  const smallestProjector = projectors.find(p => p.size === smallest)!;

  it('file card: counts a projector for a repo never added', async () => {
    memoryLine(needWith(smallestProjector) - 1);
    const view = renderFileCard(sized);
    await settle();
    expect(warning(view)).toBe(true);
  });

  it.each(each)('file card: counts stored %s', async (_n, p) => {
    await store(p.id);
    memoryLine(needWith(p) - 1);
    const over = renderFileCard(sized);
    await settle();
    expect(warning(over)).toBe(true);
    over.unmount();

    memoryLine(needWith(p));
    const under = renderFileCard(sized);
    await settle();
    expect(warning(under)).toBe(false);
  });

  it('file card: follows a choice stored while it is on screen', async () => {
    const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
    await store(small.id);
    memoryLine(needWith(small));
    const view = renderFileCard(sized);
    await settle();
    const before = warning(view);
    act(() => modelStore.setDefaultProjectionModel(id, large.id));
    await settle();
    expect([before, warning(view)]).toEqual([false, true]);
  });

  // The model card warns once the model is on disk.
  const storeDownloaded = async (projectorId: string) => {
    await store(projectorId);
    onDisk = [TEXT];
    await modelStore.refreshDownloadStatuses();
  };

  it.each(each)('model card: counts stored %s', async (_n, p) => {
    await storeDownloaded(p.id);
    memoryLine(needWith(p) - 1);
    const view = renderModelCard();
    await waitFor(() => expect(warning(view)).toBe(true));
  });

  it.each(each)('model card: the memory line counts %s', async (_n, p) => {
    await storeDownloaded(p.id);
    const view = renderModelCard();
    await settle();
    fireEvent.press(view.getByTestId('expand-details-button'));
    await settle();
    expect(
      view.getByTestId('memory-requirement-text').props.children,
    ).toContain(formatBytes(needWith(p), 1));
  });

  it('model card: follows Vision turned off while it is on screen', async () => {
    await storeDownloaded(smallestProjector.id);
    memoryLine(needWith(smallestProjector) - 1);
    const view = renderModelCard();
    await waitFor(() => expect(warning(view)).toBe(true));
    await act(async () => {
      await modelStore.setModelVisionEnabled(id, false);
    });
    await settle();
    expect(warning(view)).toBe(false);
  });

  it('model card: follows a choice stored while it is on screen', async () => {
    const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
    await storeDownloaded(small.id);
    memoryLine(needWith(small));
    const view = renderModelCard();
    await settle();
    const before = warning(view);
    act(() => modelStore.setDefaultProjectionModel(id, large.id));
    await settle();
    expect([before, warning(view)]).toEqual([false, true]);
  });
});

describe('a file acted on before its details load', () => {
  // A copy, as the store fills in the details of the entry it holds.
  const unsized = (): HuggingFaceModel => ({
    ...searchResult,
    siblings: searchResult.siblings.map(s => ({...s})),
  });
  const unsizedRecords = () =>
    modelStore.models.filter(m => m.size <= 0).map(m => m.filename);
  const failure = () => modelStore.downloadError?.message;
  const pressSheetDownload = async (view: ReturnType<typeof render>) => {
    fireEvent.press(view.getByText(/vision/i));
    await act(async () => {
      fireEvent.press(view.getByText('Download'));
      await new Promise(resolve => setTimeout(resolve, 400));
    });
  };
  /** The list an older build leaves behind. */
  const storeUnsized = async (projector = projectors[0].id) => {
    await modelStore.addHFModel(unsized(), file(unsized(), TEXT));
    runInAction(() => {
      record().defaultProjectionModel = projector;
      record().completionSettings = {
        ...record().completionSettings,
        temperature: 0.123,
      };
    });
  };
  const presets = async () => {
    const models: Model[] = await (modelStore as any).resolvePresets();
    expect(models.length).toBeGreaterThan(0);
    runInAction(() => {
      modelStore.models = models;
    });
    return models.map(m => m.id);
  };
  const bookmarkIcon = (view: ReturnType<typeof render>) =>
    view
      .UNSAFE_getAllByType(IconButton)
      .find(b => b.props.testID === 'bookmark-button')!.props.icon;

  it('stores and starts nothing from the Vision sheet', async () => {
    await pressSheetDownload(renderFileCard(unsized()));
    expect(modelStore.models).toEqual([]);
    expect(started).toEqual([]);
  });

  it('stores no model without a size from the bookmark', async () => {
    const view = renderFileCard(unsized());
    fireEvent.press(view.getByTestId('bookmark-button'));
    await settle();
    expect(unsizedRecords()).toEqual([]);
  });

  it('downloads from the Vision sheet once the repo is opened with sizes', async () => {
    const early = renderFileCard(unsized());
    await pressSheetDownload(early);
    early.unmount();
    modelStore.clearDownloadError();

    await pressSheetDownload(renderFileCard(await openInSearch()));
    expect({
      size: record().size,
      text: started.includes(TEXT),
      error: failure(),
    }).toEqual({size: T, text: true, error: undefined});
  });

  it.each(each)(
    'downloads %s with a sized model when its record has no size',
    async (name, p) => {
      await modelStore.addHFModel(unsized(), file(unsized(), OTHER_TEXT));
      const opened = await openInSearch();
      await act(async () => {
        await modelStore.downloadHFModel(opened, file(opened, TEXT), {
          enableVision: true,
          projectionModelId: p.id,
        });
      });
      await settle();
      expect({started, error: failure()}).toEqual({
        started: [TEXT, name],
        error: undefined,
      });
    },
  );

  it.each(each)(
    'a stored model without a size downloads with %s from its model card',
    async (name, p) => {
      await storeUnsized(p.id);
      const view = renderModelCard();
      await settle();
      expect(view.canDownload()).toBe(true);

      fireEvent.press(view.getByTestId('download-button'));
      await settle(400);
      expect({
        started,
        size: record().size,
        temperature: record().completionSettings.temperature,
        projector: record().defaultProjectionModel,
      }).toEqual({
        started: [TEXT, name],
        size: T,
        temperature: 0.123,
        projector: p.id,
      });
    },
  );

  it.each(
    each.flatMap(([name, p]) => [
      [name, 'neither size', 0, p] as const,
      [name, "not the projector's size", T, p] as const,
    ]),
  )(
    'is refused when it does not fit with %s, stored with %s',
    async (_n, _stored, size, p) => {
      await storeUnsized(p.id);
      runInAction(() => {
        record().size = size;
      });
      free = T + p.size - 1;
      await act(async () => {
        await modelStore.checkSpaceAndDownload(id);
      });
      expect({
        started,
        size: record().size,
        error: modelStore.downloadError?.code,
      }).toEqual({started: [], size: T, error: 'storage'});
    },
  );

  it('a model recreated from a Pal copy without a size downloads', async () => {
    await storeUnsized();
    const copy: Model = observable(JSON.parse(JSON.stringify(record())));
    runInAction(() => {
      modelStore.models = [];
    });
    await act(async () => {
      await downloadModel(copy);
    });
    await settle();
    expect({size: record().size, text: started.includes(TEXT)}).toEqual({
      size: T,
      text: true,
    });
    expect(record().hfModelFile?.oid).toBe(file(sized, TEXT).oid);
    expect([copy.size, copy.hfModelFile?.oid]).toEqual([0, undefined]);
  });

  it('reads the missing size with the Hugging Face token', async () => {
    await storeUnsized();
    runInAction(() => {
      hfStore.hfToken = 'hf_test';
    });
    await act(async () => {
      await modelStore.checkSpaceAndDownload(id);
    });
    runInAction(() => {
      hfStore.hfToken = null;
    });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining(searchResult.id),
      expect.objectContaining({
        headers: expect.objectContaining({Authorization: 'Bearer hf_test'}),
      }),
    );
  });

  describe('when the details cannot be read', () => {
    const {errors} = l10n.en;
    const status = (code: number) => async () => ({
      ok: false,
      status: code,
      statusText: '',
    });
    const offline = async () => {
      throw new TypeError('Network request failed');
    };
    const notAList = async () => ({
      ok: true,
      json: async () => ({error: 'x'}),
    });
    const attempt = async (answer: () => Promise<unknown>) => {
      (global as any).fetch = jest.fn(answer);
      await act(async () => {
        await modelStore.checkSpaceAndDownload(id);
      });
    };
    const shown = () => ({
      code: modelStore.downloadError?.code,
      message: failure(),
    });

    it.each([
      ['offline', offline, 'network', errors.hfNetworkError],
      ['401', status(401), 'authentication', errors.hfAuthenticationError],
      ['403', status(403), 'authorization', errors.hfAuthorizationError],
      ['404', status(404), 'network', errors.downloadSizeUnknown],
      ['503', status(503), 'network', errors.hfServerError],
      [
        'an answer that is not a list',
        notAList,
        'network',
        errors.hfNetworkError,
      ],
      [
        'file gone from the repo',
        async () => ({ok: true, json: async () => []}),
        'network',
        errors.downloadSizeUnknown,
      ],
    ])(
      '%s: says so, and the next tap works',
      async (_n, answer, code, message) => {
        await storeUnsized();
        await attempt(answer);
        expect(started).toEqual([]);
        expect(shown()).toEqual({code, message});
        expect(record().size).toBe(0);

        await attempt(async () => ({ok: true, json: async () => tree}));
        expect(started).toEqual([TEXT, projectors[0].filename]);
      },
    );

    it('a model stored without its repo is not refused for space', async () => {
      await storeUnsized();
      runInAction(() => {
        record().hfModel = undefined;
      });
      await attempt(offline);
      expect(global.fetch).not.toHaveBeenCalled();
      expect(shown()).toEqual({
        code: 'network',
        message: errors.downloadSizeUnknown,
      });
    });

    it('gives up on a request that never answers', async () => {
      await storeUnsized();
      (global as any).fetch = jest.fn(
        (_url: string, {signal}: RequestInit) =>
          new Promise((_resolve, reject) =>
            signal!.addEventListener('abort', () =>
              reject(new Error('Aborted')),
            ),
          ),
      );
      jest.useFakeTimers();
      try {
        const run = modelStore.checkSpaceAndDownload(id);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(29000);
        });
        expect(modelStore.isDownloading(id)).toBe(true);
        await act(async () => {
          await jest.advanceTimersByTimeAsync(2000);
        });
        await run;
      } finally {
        jest.useRealTimers();
      }
      expect(modelStore.isDownloading(id)).toBe(false);
      expect(shown()).toEqual({
        code: 'network',
        message: errors.hfNetworkError,
      });
    });

    describe.each(['android', 'ios'] as const)('on %s', os => {
      it.each([
        ['offline', offline, errors.hfNetworkError],
        ['401', status(401), errors.hfAuthenticationError],
        ['404', status(404), errors.downloadSizeUnknown],
        ['503', status(503), errors.hfServerError],
        ['an answer that is not a list', notAList, errors.hfNetworkError],
      ])(
        '%s: a sized text model still starts, and its projector reports why it does not',
        async (_n, answer, message) => {
          Platform.OS = os;
          await storeUnsized();
          runInAction(() => {
            record().size = T;
          });
          await attempt(answer);
          expect(started).toEqual([TEXT]);
          expect({
            message: failure(),
            for: modelStore.downloadError?.metadata?.modelId,
          }).toEqual({message, for: projectors[0].id});
        },
      );
    });
  });

  describe.each([
    ['are loading', unsized],
    [
      'say a size of 0',
      () => ({
        ...unsized(),
        siblings: unsized().siblings.map(s => ({...s, size: 0})),
      }),
    ],
    [
      'failed to load',
      async () => {
        (global as any).fetch = jest.fn(async () => ({
          ok: false,
          statusText: 'Service Unavailable',
        }));
        return openInSearch();
      },
    ],
    [
      'arrive after a new search replaced the results',
      async () => {
        const shown = unsized();
        runInAction(() => {
          hfStore.models = [shown];
        });
        let answer = () => {};
        (global as any).fetch = jest.fn(
          () =>
            new Promise(resolve => {
              answer = () => resolve({ok: true, json: async () => tree});
            }),
        );
        const details = hfStore.fetchModelFileDetails(shown.id);
        runInAction(() => {
          hfStore.models = [];
        });
        answer();
        await details;
        return shown;
      },
    ],
  ])('while details %s', (_when, open) => {
    it('a file card is not bookmarked and its bookmark offers no removal', async () => {
      const before = await presets();
      const view = renderFileCard(await open());
      expect(bookmarkIcon(view)).toBe('bookmark-outline');

      fireEvent.press(view.getByTestId('bookmark-button'));
      await settle();
      expect(Alert.alert).not.toHaveBeenCalled();
      expect(modelStore.models.map(m => m.id)).toEqual(
        expect.arrayContaining(before),
      );
      expect(unsizedRecords()).toEqual([]);
    });

    it('a file card is not shown as downloaded for another model on disk', async () => {
      await presets();
      runInAction(() => {
        modelStore.models[0].isDownloaded = true;
      });
      const view = renderFileCard(await open());
      expect(
        view.queryByText(
          l10n.en.models.multimodal.visionControls.visionEnabled,
        ),
      ).toBeNull();
    });
  });

  it('with details loaded, bookmark and removal act on the shown file', async () => {
    const before = await presets();
    const view = renderFileCard(await openInSearch());
    expect(bookmarkIcon(view)).toBe('bookmark-outline');
    fireEvent.press(view.getByTestId('bookmark-button'));
    await settle();
    expect(record().size).toBe(T);
    expect(bookmarkIcon(view)).toBe('bookmark');

    fireEvent.press(view.getByTestId('bookmark-button'));
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2];
    act(() => buttons[1].onPress());
    expect(record()).toBeUndefined();
    expect(modelStore.models.map(m => m.id)).toEqual(
      expect.arrayContaining(before),
    );
  });

  it('with details loaded, delete acts on the shown file', async () => {
    await presets();
    await store(projectors[0].id);
    runInAction(() => {
      modelStore.models[0].isDownloaded = true;
      record().isDownloaded = true;
    });
    const deleted = jest.spyOn(modelStore, 'deleteModel').mockResolvedValue();
    const view = renderFileCard(await openInSearch());
    fireEvent.press(view.getByTestId('download-button'));
    const buttons = (Alert.alert as jest.Mock).mock.calls[0][2];
    await act(async () => buttons[1].onPress());
    expect(deleted.mock.calls.map(([m]) => m.id)).toEqual([id]);
    deleted.mockRestore();
  });

  it('a sized model downloads without asking for its details again', async () => {
    await store(projectors[0].id);
    await act(async () => {
      await modelStore.checkSpaceAndDownload(id);
    });
    expect(started).toEqual([TEXT, projectors[0].filename]);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  describe('while a tapped model waits for its details', () => {
    /** Holds each details request until the test answers or fails it. */
    const holdDetails = () => {
      const requests: {answer: () => void; fail: () => void}[] = [];
      (global as any).fetch = jest.fn(
        () =>
          new Promise((resolve, reject) =>
            requests.push({
              answer: () => resolve({ok: true, json: async () => tree}),
              fail: () => reject(new TypeError('Network request failed')),
            }),
          ),
      );
      return requests;
    };
    const tap = async () => {
      const run = modelStore.checkSpaceAndDownload(id);
      await settle();
      return {run};
    };
    const both = [TEXT, projectors[0].filename];

    it('more taps send no request and start nothing twice', async () => {
      await storeUnsized();
      const requests = holdDetails();
      const taps = [await tap(), await tap(), await tap()];
      expect(requests).toHaveLength(1);
      requests[0].answer();
      await Promise.all(taps.map(t => t.run));
      expect(started).toEqual(both);
    });

    it('its card offers Cancel, and a cancelled request cannot affect the next tap', async () => {
      await storeUnsized();
      const requests = holdDetails();
      const view = renderModelCard();
      await settle();
      fireEvent.press(view.getByTestId('download-button'));
      await settle();
      fireEvent.press(view.getByTestId('cancel-button'));
      await settle();
      fireEvent.press(view.getByTestId('download-button'));
      await settle();

      requests[0].fail();
      await settle();
      expect(view.queryByTestId('cancel-button')).toBeTruthy();
      requests[1].answer();
      await settle(200);
      expect(started).toEqual(both);
      expect(modelStore.downloadError).toBeNull();
    });

    it('removed, added again and tapped, it starts once', async () => {
      await storeUnsized();
      const requests = holdDetails();
      const first = await tap();
      modelStore.removeModelFromList(record());
      await store(projectors[0].id);
      const second = await tap();
      requests.forEach(request => request.answer());
      await Promise.all([first.run, second.run]);
      expect(started).toEqual(both);
      expect(modelStore.downloadError).toBeNull();
    });

    it.each([
      ['cancelled', () => modelStore.cancelDownload(id)],
      [
        'dropped from the list',
        () =>
          runInAction(() => {
            modelStore.models = [];
          }),
      ],
    ])('%s, it starts nothing and shows no error', async (_n, stop) => {
      await storeUnsized();
      const requests = holdDetails();
      const {run} = await tap();
      await stop();
      requests[0].answer();
      await run;
      expect(started).toEqual([]);
      expect(modelStore.downloadError).toBeNull();
      expect(modelStore.isDownloading(id)).toBe(false);
    });

    it('it starts when another waiting model of the repo is cancelled', async () => {
      await storeUnsized();
      await modelStore.addHFModel(unsized(), file(unsized(), OTHER_TEXT));
      const otherId = `${sized.id}/${OTHER_TEXT}`;
      const requests = holdDetails();
      const {run} = await tap();
      const otherRun = modelStore.checkSpaceAndDownload(otherId);
      await settle();
      expect(requests).toHaveLength(2);
      await modelStore.cancelDownload(otherId);
      requests.forEach(request => request.answer());
      await Promise.all([run, otherRun]);
      expect(started).toEqual(both);
    });

    it.each(['android', 'ios'] as const)(
      'one Cancel also stops its download that already runs, %s',
      async os => {
        Platform.OS = os;
        (RNFS.downloadFile as jest.Mock).mockReturnValue({
          jobId: 1,
          promise: new Promise(() => {}),
        });
        await storeUnsized();
        runInAction(() => {
          record().size = T;
        });
        const requests = holdDetails();
        await tap();
        requests[0].fail();
        await settle();
        const view = renderFileCard(sized);
        await pressSheetDownload(view);
        expect(modelStore.pendingDetails.has(id)).toBe(true);

        fireEvent.press(view.getByTestId('cancel-button'));
        await settle(200);
        expect(view.queryByTestId('cancel-button')).toBeNull();
        requests.slice(1).forEach(request => request.fail());
        await settle();
        expect(modelStore.isDownloading(id)).toBe(false);
      },
    );

    it('a projector chosen meanwhile is the one that must fit', async () => {
      const [small, large] = [...projectors].sort((a, b) => a.size - b.size);
      await storeUnsized(small.id);
      const requests = holdDetails();
      free = T + small.size;
      const {run} = await tap();
      act(() => modelStore.setDefaultProjectionModel(id, large.id));
      requests[0].answer();
      await run;
      expect(started).toEqual([]);
      expect(modelStore.downloadError?.code).toBe('storage');
    });

    it('with Vision turned off meanwhile only the text model must fit', async () => {
      await storeUnsized();
      const requests = holdDetails();
      free = T;
      const {run} = await tap();
      await act(async () => {
        await modelStore.setModelVisionEnabled(id, false);
      });
      requests[0].answer();
      await run;
      expect(started).toEqual([TEXT]);
    });

    it("a downloaded model's projector offer turns into progress", async () => {
      await storeUnsized();
      runInAction(() => {
        record().size = T;
        record().isDownloaded = true;
      });
      holdDetails();
      const view = renderModelCard();
      await settle();
      fireEvent.press(view.getByTestId('projection-warning-badge'));
      await settle();
      expect(view.queryByTestId('projection-warning-badge')).toBeNull();
      expect(view.queryByTestId('projector-download-progress')).toBeTruthy();
    });
  });

  it('reading the details leaves files on disk, sized records and other repos alone', async () => {
    await storeUnsized();
    const other = file(unsized(), OTHER_TEXT);
    const onDiskProjector = modelStore.models.find(
      m => m.id === projectors[0].id,
    )!;
    runInAction(() => {
      onDiskProjector.isDownloaded = true;
      modelStore.models.push(
        {...hfAsModel(unsized(), other), size: 123},
        hfAsModel({...unsized(), id: 'someone/else'}, other),
      );
    });
    const kept = [onDiskProjector, ...modelStore.models.slice(-2)];
    const details = () => kept.map(m => [m.size, m.hfModelFile?.oid]);
    const before = details();
    await act(async () => {
      await modelStore.checkSpaceAndDownload(id);
    });
    expect(record().size).toBe(T);
    expect(before).toEqual([
      [0, undefined],
      [123, undefined],
      [0, undefined],
    ]);
    expect(details()).toEqual(before);
  });
});
