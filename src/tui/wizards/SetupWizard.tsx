import React, { useEffect, useState, useRef } from 'react';
import { Box, Text } from 'ink';
import TextInput from 'ink-text-input';
import { ScreenFrame } from '../components/ScreenFrame.js';
import { SelectList } from '../components/SelectList.js';
import { ProviderForm, type ProviderDraft } from '../screens/ProviderForm.js';
import { LaunchAgent } from '../screens/LaunchAgent.js';
import { useKeyInput } from '../use-key-input.js';
import type { AgentInstallStatus } from '../../config/store.js';
import { readConfig } from '../../config/store.js';
import { addProvider } from '../../providers/provider-manager.js';
import { addProfile } from '../../profiles/profile-manager.js';
import type { Profile, Provider, ModelConfig } from '../../config/schema.js';
import type { ExecRequest } from '../../launcher/independent.js';
import { modelCatalogWarnings } from '../../config/model-catalog.js';
import { validateProviderConnection } from '../../config/validation.js';
import { DEFAULT_BASE_URLS, PROVIDER_PRESETS } from '../../config/defaults.js';
import { fetchProviderModels, isOpenAICompatible, resolveModelsBaseUrl } from '../provider-api.js';
import { mapRussianLayout } from '../keyboard-layout.js';
import { sanitizeFieldValue } from '../sanitize-field-value.js';

const SERVICES = PROVIDER_PRESETS;

export function SetupWizard({
  onBack,
  onExec,
  dev,
  agentStatusCache,
}: {
  onBack: () => void;
  onExec: (req: ExecRequest) => void;
  dev?: boolean;
  agentStatusCache?: Record<string, AgentInstallStatus>;
}) {
  const [step, setStep] = useState<
    'provider' | 'service' | 'connect' | 'connection' | 'model' | 'profile' | 'launch'
  >('provider');
  const [providers, setProviders] = useState<Provider[]>([]);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [provider, setProvider] = useState<Provider>();
  const [profile, setProfile] = useState<Profile>();
  const [cursor, setCursor] = useState(0);
  const [draft, setDraft] = useState<ProviderDraft>();
  const [model, setModel] = useState('');
  const [name, setName] = useState('');
  const [status, setStatus] = useState('Loading configuration...');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [serviceName, setServiceName] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [catalog, setCatalog] = useState<ModelConfig[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const request = useRef<AbortController>();
  const models = provider?.models ?? catalog;
  const asModel = (name: string): ModelConfig => ({ name, capabilities: { image: true, video: false, audio: false } });
  useEffect(() => () => request.current?.abort(), []);
  const connect = async () => {
    if (!draft || request.current) return;
    try {
      validateProviderConnection({ ...draft, customApiModes: draft.customApiModes ?? undefined }, providers);
    } catch (err) {
      setStatus(`Error: ${String(err)}. Tab to Advanced to edit connection settings.`);
      return;
    }
    setProvider(undefined);
    setCatalog([]);
    setCursor(0);
    setName('');
    if (!isOpenAICompatible(draft.type) || (draft.type === 'custom-api' && !draft.customApiModes?.openai)) {
      setStatus('Catalog unavailable for this API format. Enter a model ID.');
      setStep('model');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setConnecting(true);
    setStatus('Loading model catalog...');
    const result = await fetchProviderModels(resolveModelsBaseUrl(draft.type, draft.baseUrl), draft.apiKey, controller.signal);
    if (controller.signal.aborted || request.current !== controller) return;
    request.current = undefined;
    setConnecting(false);
    setCatalog(result.ok ? result.models.map(asModel) : []);
    setStatus(result.ok && result.models.length ? '' : `Catalog unavailable${result.ok ? '' : ': ' + result.error.replace(/[.!]$/, '')}. Enter a model ID or Esc to retry.`);
    setStep('model');
  };
  useEffect(() => {
    let cancelled = false;
    readConfig()
      .then((config) => {
        if (cancelled) return;
        setProviders(config.providers);
        setProfiles(config.profiles);
        setStatus('');
        setLoaded(true);
        if (!config.providers.length) setStep('service');
      })
      .catch((err) => { if (!cancelled) setStatus(`Error: ${String(err)}`); });
    return () => { cancelled = true; };
  }, []);
  const chooseModel = async (chosen: string) => {
    if (savingRef.current) return;
    setModel(chosen);
    if (!provider && draft) {
      savingRef.current = true;
      setSaving(true);
      try {
        const saved = await addProvider({ ...draft, models: catalog.length ? catalog : [asModel(chosen)], customApiModes: draft.customApiModes ?? undefined });
        setProvider(saved);
        setProviders(items => [...items, saved]);
      } catch (err) {
        setStatus(`Error: ${String(err)}. Draft retained; retry or go back.`);
        return;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    }
    setStatus('');
    if (!name) {
      const base = chosen.split('/').pop() || 'default';
      let proposed = base;
      for (let n = 2; profiles.some((p) => p.name === proposed); n++) proposed = `${base} ${n}`;
      setName(proposed);
    }
    setStep('profile');
  };
  useKeyInput((input, key) => {
    if (['connection', 'launch'].includes(step) || savingRef.current) return;
    if (key.escape) {
      if (connecting) {
        request.current?.abort(); request.current = undefined;
        setConnecting(false); setStatus('Connection cancelled. Enter to retry.'); return;
      }
      setStatus('');
      if (step === 'connect') { setStep('service'); setCursor(Math.max(0, SERVICES.findIndex(s => s.name === serviceName))); return; }
      if (step === 'profile') {
        setStep('model');
        const index = models.findIndex(m => m.name === model);
        setCursor(index < 0 ? models.length : index);
      } else if (step === 'model') {
        setStep(provider ? 'provider' : 'connect');
        setCursor(0);
      } else if (step === 'service' && providers.length) {
        setStep('provider');
        setCursor(0);
      } else onBack();
      return;
    }
    if (!loaded || connecting || key.ctrl || key.meta) return;
    if (step === 'connect') {
      if (key.tab || key.upArrow || key.downArrow) setAdvanced(v => !v);
      else if (key.return) {
        if (advanced) setStep('connection');
        else void connect();
      }
      return;
    }
    const total =
      step === 'provider'
        ? providers.length + 1
        : step === 'service'
          ? SERVICES.length
          : models.length + 1;
    if (step !== 'profile' && key.upArrow) setCursor((i) => Math.max(0, i - 1));
    else if (step !== 'profile' && key.downArrow) setCursor((i) => Math.min(total - 1, i + 1));
    else if (key.return) {
      if (step === 'provider') {
        if (cursor === providers.length) setStep('service');
        else {
          setProvider(providers[cursor]);
          setName(''); setModel('');
          setStep('model');
        }
        setCursor(0);
      } else if (step === 'service') {
        const service = SERVICES[cursor]!;
        setDraft((existing) =>
          serviceName === service.name && existing
            ? existing
            : {
                name: service.name === 'Custom endpoint' ? '' : service.name,
                type: service.type,
                apiKey: '',
                baseUrl: service.baseUrl ?? '',
                models: [],
                customApiModes: null,
              },
        );
        if (serviceName !== service.name) setModel('');
        setServiceName(service.name);
        setProvider(undefined);
        setAdvanced(false);
        setStep(service.name === 'Custom endpoint' ? 'connection' : 'connect');
      } else if (step === 'model') {
        const chosen = models[cursor]?.name ?? model.trim();
        if (chosen) void chooseModel(chosen);
        else setStatus('Error: enter a model name.');
      } else if (step === 'profile' && provider) {
        const existing = profiles.find(
          (p) =>
            p.name === name.trim() &&
            p.models.length === 1 &&
            p.models[0]?.model === model &&
            p.models[0]?.providerId === provider.id,
        );
        if (existing) {
          setProfile(existing);
          setStep('launch');
          return;
        }
        savingRef.current = true;
        setSaving(true);
        setStatus('Saving profile...');
        addProfile({ name: name.trim(), models: [{ providerId: provider.id, model }] })
          .then((result) => {
            setProfile(result);
            setProfiles((items) => [...items, result]);
            setStep('launch');
            setStatus('');
          })
          .catch((err) => setStatus(`Error: ${String(err)}`))
          .finally(() => {
            savingRef.current = false;
            setSaving(false);
          });
      }
    }
  });
  if (step === 'connection')
    return (
      <ProviderForm
        initialDraft={draft}
        connectionOnly
        providers={providers}
        onCancel={() => setStep(serviceName === 'Custom endpoint' && !draft?.name ? 'service' : 'connect')}
        onSubmit={async data => {
          if (serviceName === 'Custom endpoint' && !data.baseUrl?.trim()) throw new Error('Custom endpoint requires a Base URL.');
          setDraft({ ...data, baseUrl: data.baseUrl ?? '', customApiModes: data.customApiModes ?? null });
          setAdvanced(false);
          setStatus('');
          setStep('connect');
        }}
      />
    );
  if (step === 'launch' && profile)
    return (
      <LaunchAgent
        dev={dev}
        agentStatusCache={agentStatusCache}
        initialProfileId={profile.id}
        forceReview
        onBack={() => {
          setStep('profile');
          setCursor(0);
        }}
        onExec={onExec}
      />
    );
  return (
    <ScreenFrame
      title="Set up AgentO"
      step={
        step === 'service'
          ? '1/3 · Connect · Provider service'
          : step === 'provider'
            ? '1/3 · Connect'
            : step === 'model'
              ? '2/3 · Model'
              : step === 'connect' ? '1/3 · Connect' : '2/3 · Profile'
      }
      status={status}
      actions={
        step === 'profile'
          ? 'Enter: save / use profile and choose agent | Esc: model'
          : step === 'connect' ? 'Enter Connect | Tab Advanced | Esc back' : '↑↓ choose | Enter continue | Esc back'
      }
    >
      {step === 'provider' && (
        <SelectList
          items={[
            ...providers.map((p) => ({ id: p.id, name: p.name })),
            { id: 'add', name: '+ Connect another provider' },
          ]}
          selected={cursor}
          renderItem={(item, i, selected) => (
            <Text color={selected ? 'green' : undefined}>
              {selected ? '▶ ' : '  '}
              {item.name}
            </Text>
          )}
        />
      )}
      {step === 'service' && (
        <SelectList
          items={SERVICES}
          selected={cursor}
          renderItem={(item, i, selected) => (
            <Text color={selected ? 'green' : undefined}>
              {selected ? '▶ ' : '  '}
              {item.name} · {item.detail}
            </Text>
          )}
        />
      )}
      {step === 'connect' && draft && <>
        <Text bold>{draft.name} · {draft.type}</Text>
        <Text dimColor wrap="truncate-middle">Endpoint: {draft.baseUrl || DEFAULT_BASE_URLS[draft.type] || '(not set)'}</Text>
        <Box><Text color={!advanced ? 'green' : undefined}>{!advanced ? '▶ ' : '  '}API key: </Text>
          <TextInput value={draft.apiKey} mask="*" focus={!advanced && !connecting} onChange={value => setDraft(d => d ? { ...d, apiKey: sanitizeFieldValue(mapRussianLayout(value)) } : d)} /></Box>
        <Text color={advanced ? 'green' : undefined}>{advanced ? '▶ ' : '  '}Advanced · name, URL, API format</Text>
        <Text dimColor>Connect loads the model catalog only; no generation request.</Text>
      </>}
      {step === 'model' && (
        <>
          <Text>{provider?.name ?? draft?.name} · Choose a model or enter its name manually.</Text>
          <SelectList
            items={[...models, asModel('Manual model ID')]}
            maxVisible={8}
            selected={cursor}
            renderItem={(item, i, selected) => (
              <Text color={selected ? 'green' : undefined}>
                {selected ? '▶ ' : '  '}
                {item.name}
              </Text>
            )}
          />
          {cursor === models.length && <TextInput value={model} onChange={value => setModel(sanitizeFieldValue(value))} focus={!saving} />}
        </>
      )}
      {step === 'profile' && (
        <>
          <Text>
            Model: {model} ({provider?.name})
          </Text>
          {provider && modelCatalogWarnings([{ providerId: provider.id, model }], [provider]).map(warning => <Text key={warning} color="yellow">{warning}</Text>)}
          <Text>Profile name:</Text>
          <TextInput
            value={name}
            onChange={(value) => setName(sanitizeFieldValue(value))}
            focus={!saving}
          />
          <Text dimColor>
            Enter saves this profile or reuses a matching saved profile. Completed steps remain
            available.
          </Text>
        </>
      )}
    </ScreenFrame>
  );
}
