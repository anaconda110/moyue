import React, { useEffect, useMemo, useState } from 'react';
import { PiRobot } from 'react-icons/pi';

import Dropdown from '@/components/Dropdown';
import Menu from '@/components/Menu';
import MenuItem from '@/components/MenuItem';
import { useDropdownContext } from '@/context/DropdownContext';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { listChatModels, type ModelChoice } from '@/services/ai/modelCatalog';
import { modelIdFor } from '@/services/ai/providers/routing';
import { withTaskModel } from '@/services/ai/taskModels';
import type { AISettings } from '@/services/ai/types';
import { useSettingsStore } from '@/store/settingsStore';

/**
 * The chat's model, at the top of the AI panel. It writes the same
 * `taskModels[provider].chat` override the settings panel edits, so switching
 * here changes the chat only: digests, analysis and the Reedy agent keep
 * their own models. "Use provider model" clears the override again.
 */
const ChatModelMenu: React.FC<{ aiSettings: AISettings }> = ({ aiSettings }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { settings, setSettings, saveSettings } = useSettingsStore();
  const dropdown = useDropdownContext();
  const [models, setModels] = useState<ModelChoice[]>([]);

  const current = modelIdFor(aiSettings, 'chat') || '';
  const override = aiSettings.taskModels?.[aiSettings.provider]?.chat;
  // The endpoint decides what the list holds; re-read it when that changes.
  const endpointKey = [
    aiSettings.provider,
    aiSettings.ollamaBaseUrl,
    aiSettings.openrouterBaseUrl,
    aiSettings.openrouterApiKey ? 'keyed' : 'keyless',
    aiSettings.aiGatewayApiKey ? 'keyed' : 'keyless',
  ].join('|');

  useEffect(() => {
    let cancelled = false;
    void listChatModels(aiSettings).then((list) => {
      if (!cancelled) setModels(list);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- endpointKey covers the fields that change the list
  }, [endpointKey]);

  const options = useMemo(() => {
    const list = models.map((model) => ({ id: model.id, label: model.label ?? model.id }));
    if (current && !list.some((model) => model.id === current)) {
      list.unshift({ id: current, label: current });
    }
    return list;
  }, [models, current]);

  const choose = async (modelId: string | null) => {
    dropdown?.closeAll();
    if (!settings) return;
    const next = {
      ...settings,
      aiSettings: withTaskModel(settings.aiSettings ?? aiSettings, 'chat', modelId),
    };
    setSettings(next);
    await saveSettings(envConfig, next);
  };

  return (
    <div className='border-base-300/50 flex items-center gap-2 border-b px-3 py-1.5'>
      <PiRobot className='text-base-content/60 size-4 shrink-0' />
      <span className='text-base-content/60 text-xs'>{_('Chat model')}</span>
      <Dropdown
        label={_('Chat model')}
        className='dropdown-end ms-auto'
        buttonClassName='btn btn-ghost btn-xs h-7 max-w-[10rem] gap-1 px-1.5'
        toggleButton={<span className='truncate text-xs'>{current}</span>}
      >
        <Menu
          className='dropdown-content no-triangle z-20 mt-1 shadow-2xl'
          onCancel={() => dropdown?.closeAll()}
        >
          <MenuItem
            label={_('Use provider model')}
            toggled={!override}
            transient
            onClick={() => void choose(null)}
          />
          {options.map((model) => (
            <MenuItem
              key={model.id}
              label={model.label}
              toggled={model.id === current}
              transient
              onClick={() => void choose(model.id)}
            />
          ))}
        </Menu>
      </Dropdown>
    </div>
  );
};

export default ChatModelMenu;
