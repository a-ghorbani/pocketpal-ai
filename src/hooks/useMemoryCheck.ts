import React, {useEffect, useState} from 'react';
import {L10nContext, formatBytes} from '../utils';
import {t} from '../locales';
import {Model} from '../utils/types';
import {isHighEndDevice} from '../utils/deviceCapabilities';
import {modelStore} from '../store';
import {
  checkNow,
  pairedDraft,
  proposeChat,
  residentNow,
  withAdded,
} from '../services/memory';
import type {MemoryFitStatus} from '../services/memory';
import {ttsRuntime} from '../services/tts/runtime';

/**
 * Hook for checking memory availability for a model.
 *
 * @param model - The model to check (or a partial model with at least size)
 * @param projectionModel - Optional mmproj model for multimodal
 */
export const useMemoryCheck = (
  model: Model | {size: number; supportsMultimodal?: boolean},
  projectionModel?: Model,
) => {
  const l10n = React.useContext(L10nContext);
  const [memoryWarning, setMemoryWarning] = useState('');
  const [shortMemoryWarning, setShortMemoryWarning] = useState('');
  const [multimodalWarning, setMultimodalWarning] = useState('');
  const [fitStatus, setFitStatus] = useState<MemoryFitStatus>('fits');

  // Read MobX observables during render so changes trigger re-render in observer components
  // This also creates stable dependencies for useEffect
  const {
    largestSuccessfulLoad,
    availableMemoryCeiling,
    contextInitParams,
    deviceTier,
  } = modelStore;
  const draftId = pairedDraft(model as Model)?.id;
  const residentEngine = ttsRuntime.getActiveEngineId();

  useEffect(() => {
    const checkMemory = async () => {
      // Reset warnings first
      setMemoryWarning('');
      setShortMemoryWarning('');
      setMultimodalWarning('');
      setFitStatus('fits');

      try {
        const memory = await checkNow(
          withAdded(residentNow(), {
            chat: proposeChat(model as Model, {projector: projectionModel}),
          }),
          'badge',
        );
        if (memory.kind === 'unavailable') {
          console.error('Memory check failed:', memory.error);
          return;
        }

        setFitStatus(memory.status);

        if (memory.status !== 'fits') {
          setShortMemoryWarning(
            memory.status === 'tight'
              ? l10n.memory.memoryTight
              : l10n.memory.lowMemory,
          );
          setMemoryWarning(
            t(l10n.memory.memoryDetailMessage, {
              needed: formatBytes(memory.needBytes, 1),
              available: formatBytes(memory.fitBytes ?? 0, 1),
            }),
          );
        }

        // Additional check for multimodal capability
        const isMultimodal =
          'supportsMultimodal' in model && model.supportsMultimodal;
        if (isMultimodal) {
          const isCapable = await isHighEndDevice();
          if (!isCapable) {
            setMultimodalWarning(l10n.memory.multimodalWarning);
          }
        }
      } catch (error) {
        // Clear all warnings when there's an error
        setMemoryWarning('');
        setShortMemoryWarning('');
        setMultimodalWarning('');
        setFitStatus('fits');
        console.error('Memory check failed:', error);
      }
    };

    checkMemory();
  }, [
    model,
    projectionModel,
    l10n,
    largestSuccessfulLoad,
    availableMemoryCeiling,
    contextInitParams,
    deviceTier,
    draftId,
    residentEngine,
  ]);

  return {memoryWarning, shortMemoryWarning, multimodalWarning, fitStatus};
};
