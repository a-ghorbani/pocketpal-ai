import {modelStore} from '../../../store';
import {
  checkNow,
  need,
  proposeChat,
  residentNow,
  withAdded,
} from '../../../services/memory';
import {isDraftOnlyModel} from '../../../utils/mtp';
import type {Pal} from '../../../types/pal';
import type {Model} from '../../../utils/types';

export type ModelOffer =
  | {kind: 'ready'; model: Model}
  | {kind: 'download'; model: Model}
  | {kind: 'none'; neededBytes?: number};

const requirement = (model: Model) =>
  need({chat: {kind: 'chat', model}}).needBytes;

const visionProjector = (model: Model): Model | undefined =>
  model.supportsMultimodal &&
  modelStore.getModelVisionPreference(model) &&
  model.defaultProjectionModel
    ? modelStore.models.find(m => m.id === model.defaultProjectionModel)
    : undefined;

const fits = async (model: Model): Promise<boolean> => {
  const target = await modelStore.prepareMetadataForCheck(model);
  const memory = await checkNow(
    withAdded(residentNow(), {
      chat: proposeChat(target, {projector: visionProjector(target)}),
    }),
    'load',
  );
  return memory.kind === 'checked' && memory.status === 'fits';
};

const byRequirement = (a: Model, b: Model) => requirement(a) - requirement(b);

const offerFor = (model: Model): ModelOffer =>
  modelStore.isModelAvailable(model.id)
    ? {kind: 'ready', model}
    : {kind: 'download', model};

export const resolveModelOffer = async (localPal: Pal): Promise<ModelOffer> => {
  const palDefault = localPal.defaultModel
    ? (modelStore.models.find(m => m.id === localPal.defaultModel?.id) ??
      localPal.defaultModel)
    : undefined;
  const recommended =
    palDefault && !isDraftOnlyModel(palDefault) ? palDefault : undefined;

  if (recommended && modelStore.isModelAvailable(recommended.id)) {
    return {kind: 'ready', model: recommended};
  }
  if (recommended && (await fits(recommended))) {
    return offerFor(recommended);
  }

  const candidates = modelStore.models.filter(
    m =>
      (m.isRulePreset || modelStore.isModelAvailable(m.id)) &&
      !isDraftOnlyModel(m),
  );
  const fitting: Model[] = [];
  for (const candidate of candidates) {
    if (await fits(candidate)) {
      fitting.push(candidate);
    }
  }
  if (fitting.length > 0) {
    return offerFor([...fitting].sort(byRequirement).at(-1)!);
  }

  const [smallest] = candidates.filter(m => m.isRulePreset).sort(byRequirement);
  return {
    kind: 'none',
    neededBytes: smallest ? requirement(smallest) : undefined,
  };
};
