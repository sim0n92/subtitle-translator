"use client";

import { useLocalStorage } from "@/app/hooks/useLocalStorage";
import { getDefaultConfig, type TranslationConfig } from "@/app/lib/translation";

export type LlmPreset = {
  id: string;
  name: string;
  config: TranslationConfig;
  sysPrompt?: string;
  userPrompt?: string;
};

// Built-in starter presets seeded for first-time users (zero stored presets).
// Once a user saves any preset, the persisted array overrides this default
// and the seeds no longer apply — safe to add more without disturbing users.
const DEFAULT_LLM_PRESETS: LlmPreset[] = [
  {
    id: "preset-docker-model-runner-qwen3.6-35b",
    name: "Docker Model Runner — Qwen3.6 35B",
    config: {
      url: "http://localhost:12434/engines/v1/chat/completions",
      apiKey: "",
      model: "ai/qwen3.6:35B",
      temperature: 0.2,
      // batchSize=1 matches DMR/llama.cpp's single inference slot — higher
      // values just queue requests, they do not parallelize on this backend.
      batchSize: 1,
      // 15 keeps each LLM call's token budget low enough that Qwen3.6 35B
      // returns all [TRANSLATE_X] markers without triggering the fallback path.
      contextWindow: 15,
      enableThinking: false,
    },
  },
];

type TranslationConfigs = Record<string, TranslationConfig>;

type UseLlmPresetsDeps = {
  translationConfigs: TranslationConfigs;
  setTranslationConfigs: React.Dispatch<React.SetStateAction<TranslationConfigs>>;
  effectiveSysPrompt: string;
  effectiveUserPrompt: string;
  setSysPrompt: (value: string) => void;
  setUserPrompt: (value: string) => void;
};

/**
 * CRUD for named "Custom LLM" presets. Each preset snapshots the current
 * llm service config + sys/user prompts so a user can jump between e.g.
 * local Ollama and a remote gateway without re-typing settings.
 */
export const useLlmPresets = ({ translationConfigs, setTranslationConfigs, effectiveSysPrompt, effectiveUserPrompt, setSysPrompt, setUserPrompt }: UseLlmPresetsDeps) => {
  const [llmPresets, setLlmPresets] = useLocalStorage<LlmPreset[]>("llmPresets", DEFAULT_LLM_PRESETS);
  const [activePresetId, setActivePresetId] = useLocalStorage<string>("activePresetId", "");

  const getLlmConfig = () => translationConfigs["llm"] || getDefaultConfig("llm");

  const saveLlmPreset = (name: string) => {
    const config = getLlmConfig();
    if (!config) return undefined;
    const preset: LlmPreset = {
      id: String(Date.now()),
      name,
      config: { ...config },
      sysPrompt: effectiveSysPrompt,
      userPrompt: effectiveUserPrompt,
    };
    setLlmPresets((prev) => [...prev, preset]);
    setActivePresetId(preset.id);
    return preset;
  };

  const loadLlmPreset = (id: string) => {
    if (!id) {
      setActivePresetId("");
      return;
    }
    const preset = llmPresets.find((p) => p.id === id);
    if (!preset) return;
    setTranslationConfigs((prev) => ({
      ...prev,
      llm: { ...preset.config },
    }));
    if (preset.sysPrompt !== undefined) setSysPrompt(preset.sysPrompt);
    if (preset.userPrompt !== undefined) setUserPrompt(preset.userPrompt);
    setActivePresetId(id);
  };

  const deleteLlmPreset = (id: string) => {
    setLlmPresets((prev) => prev.filter((p) => p.id !== id));
    if (activePresetId === id) setActivePresetId("");
  };

  const renameLlmPreset = (id: string, name: string) => {
    setLlmPresets((prev) => prev.map((p) => (p.id === id ? { ...p, name } : p)));
  };

  const updateLlmPreset = (id: string) => {
    const config = getLlmConfig();
    if (!config) return;
    setLlmPresets((prev) => prev.map((p) => (p.id === id ? { ...p, config: { ...config }, sysPrompt: effectiveSysPrompt, userPrompt: effectiveUserPrompt } : p)));
  };

  return {
    llmPresets,
    setLlmPresets,
    activePresetId,
    saveLlmPreset,
    loadLlmPreset,
    deleteLlmPreset,
    renameLlmPreset,
    updateLlmPreset,
  };
};
