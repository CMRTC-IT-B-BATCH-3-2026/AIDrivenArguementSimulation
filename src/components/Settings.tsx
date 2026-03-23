import { useState, useEffect, useMemo } from 'react';

interface SettingsProps {
  onBack: () => void;
}

interface ModelConfig {
  id: string;
  name: string;
  description: string;
  supportsLiveAPI: boolean;
  category: 'latest' | 'stable' | 'experimental' | 'unknown';
}

const LIVE_MODEL_WHITELIST = [
  'gemini-2.5-flash-native-audio-latest',
  'gemini-2.5-flash-native-audio-preview-09-2025',
  'gemini-2.5-flash-native-audio-preview-12-2025',
] as const;

const LOCAL_MODELS: ModelConfig[] = [
  {
    id: 'gemini-2.5-flash-native-audio-latest',
    name: 'Gemini 2.5 Flash Native Audio (Latest)',
    description: 'Remote model available on your key.',
    supportsLiveAPI: true,
    category: 'latest',
  },
  {
    id: 'gemini-2.5-flash-native-audio-preview-09-2025',
    name: 'Gemini 2.5 Flash Native Audio (Preview 09-2025)',
    description: 'Remote model available on your key.',
    supportsLiveAPI: true,
    category: 'latest',
  },
  {
    id: 'gemini-2.5-flash-native-audio-preview-12-2025',
    name: 'Gemini 2.5 Flash Native Audio (Preview 12-2025)',
    description: 'Remote model available on your key.',
    supportsLiveAPI: true,
    category: 'latest',
  },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '2026 Standard: Optimized for Realtime Live API.', supportsLiveAPI: true, category: 'latest' },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: 'Highest reasoning for complex analysis.', supportsLiveAPI: false, category: 'latest' },
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', description: 'Stable 2.0 variant for multimodal interaction.', supportsLiveAPI: true, category: 'stable' },
  { id: 'gemini-2.0-flash-lite', name: 'Gemini 2.0 Flash Lite', description: 'Ultra-low latency variant.', supportsLiveAPI: true, category: 'stable' },
  { id: 'gemini-1.5-flash', name: 'Gemini 1.5 Flash', description: 'Reliable legacy performance.', supportsLiveAPI: true, category: 'stable' },
  { id: 'gemini-1.5-pro', name: 'Gemini 1.5 Pro', description: 'Legacy high-intelligence model.', supportsLiveAPI: true, category: 'stable' },
];

export default function Settings({ onBack }: SettingsProps) {
  const [apiKey, setApiKey] = useState<string>('');
  
  const [liveModel, setLiveModel] = useState<string>(() => localStorage.getItem('debate_master_live_model') || 'gemini-2.5-flash-native-audio-preview-12-2025');
  const [analysisModel, setAnalysisModel] = useState<string>(() => localStorage.getItem('debate_master_analysis_model') || 'gemini-2.5-pro');
  
  const [showApiKey, setShowApiKey] = useState<boolean>(false);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Validation / ListModels state
  const [validating, setValidating] = useState<boolean>(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [availableRemoteModels, setAvailableRemoteModels] = useState<string[] | null>(null);
  const [liveModelStatus, setLiveModelStatus] = useState<{ state: 'idle' | 'checking' | 'valid' | 'invalid'; message?: string }>({ state: 'idle' });

  useEffect(() => {
    const savedKey = localStorage.getItem('debate_master_api_key') || '';
    setApiKey(savedKey);
  }, []);

  const handleSave = () => {
    setSaveStatus('saving');
    localStorage.setItem('debate_master_api_key', apiKey.trim());
    localStorage.setItem('debate_master_live_model', liveModel);
    localStorage.setItem('debate_master_analysis_model', analysisModel);

    setTimeout(() => {
      setSaveStatus('saved');
      setTimeout(() => setSaveStatus('idle'), 1200);
    }, 300);
  };

  const validateApiKey = async () => {
    setValidating(true);
    setValidationError(null);
    setAvailableRemoteModels(null);

    if (!apiKey.trim()) {
      setValidationError('API key is empty.');
      setValidating(false);
      return;
    }

    // Checking v1beta is necessary for the Live API and 2.5 models
    const endpoints = [
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`,
      `https://generativelanguage.googleapis.com/v1/models?key=${encodeURIComponent(apiKey.trim())}`,
    ];

    let lastErr: any = null;
    for (const url of endpoints) {
      try {
        const resp = await fetch(url, { method: 'GET' });
        if (!resp.ok) {
          lastErr = { status: resp.status, text: await resp.text() };
          continue;
        }
        const data = await resp.json();
        const modelIds: string[] = Array.isArray(data.models)
          ? data.models.map((m: any) => m.name || m.id || m.modelId).filter(Boolean)
          : [];

        setAvailableRemoteModels(modelIds);
        localStorage.setItem('debate_master_available_models', JSON.stringify(modelIds));

        const remoteFlat = modelIds.map(id => id.replace(/^models\//, '').trim());
        
        // Priority check for Live API models
        for (const candidate of LIVE_MODEL_WHITELIST) {
          if (remoteFlat.includes(candidate)) {
            setLiveModel(candidate);
            break;
          }
        }

        setValidating(false);
        return;
      } catch (e) {
        lastErr = e;
      }
    }

    setValidationError(typeof lastErr === 'object' && lastErr !== null ? `ListModels failed: ${JSON.stringify(lastErr)}` : String(lastErr));
    setValidating(false);
  };

  const testLiveModel = async (modelId: string) => {
    if (!apiKey.trim()) {
      return { ok: false, message: 'API key is empty. Add your key first.' };
    }

    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}?key=${encodeURIComponent(apiKey.trim())}`;
      const resp = await fetch(url, { method: 'GET' });
      if (!resp.ok) {
        const text = await resp.text();
        return { ok: false, message: `Model check failed: ${resp.status} ${text}` };
      }

      const data = await resp.json();
      const methods: string[] | undefined = data.supportedGenerationMethods || data.supportedMethods;
      if (Array.isArray(methods) && !methods.includes('bidiGenerateContent')) {
        return { ok: false, message: 'This model does not support Live (bidiGenerateContent). Choose another model.' };
      }

      return { ok: true };
    } catch (e) {
      return { ok: false, message: `Model check failed: ${e instanceof Error ? e.message : String(e)}` };
    }
  };

  const handleSelectLiveModel = async (modelId: string) => {
    setLiveModelStatus({ state: 'checking', message: 'Testing model for Live API support...' });
    const result = await testLiveModel(modelId);
    if (result.ok) {
      setLiveModel(modelId);
      setLiveModelStatus({ state: 'valid', message: 'Live API supported for this model.' });
    } else {
      setLiveModelStatus({ state: 'invalid', message: result.message || 'Model is not supported for Live API.' });
    }
  };

  const mergedModels = useMemo((): ModelConfig[] => {
    const map = new Map<string, ModelConfig>();
    for (const m of LOCAL_MODELS) map.set(m.id, m);
    
    if (availableRemoteModels) {
      for (const raw of availableRemoteModels) {
        const id = raw.replace(/^models\//, '').trim();
        if (!id || map.has(id)) continue;
        
        // Flash models usually support Live API
        const isFlash = /flash/i.test(id);
        const supportsLiveAPI = isFlash && (id.includes('1.5') || id.includes('2.0') || id.includes('2.5'));
        
        map.set(id, {
          id,
          name: id,
          description: 'Remote model available on your key.',
          supportsLiveAPI,
          category: 'unknown'
        });
      }
    }
    return Array.from(map.values());
  }, [availableRemoteModels]);

  const liveModels = mergedModels.filter(m => LIVE_MODEL_WHITELIST.includes(m.id as typeof LIVE_MODEL_WHITELIST[number]));
  const analysisModels = mergedModels.filter(
    (model) => !LIVE_MODEL_WHITELIST.includes(model.id as typeof LIVE_MODEL_WHITELIST[number])
  );

  const liveModelWarning = availableRemoteModels
    ? !availableRemoteModels.some((id) => id.includes(liveModel))
      ? `Warning: Your key may not have access to "${liveModel}" for Live features.`
      : null
    : null;

  return (
    <div className="w-full h-full overflow-y-auto p-4 md:p-8 scrollbar-thin bg-void">
      <div className="max-w-4xl mx-auto">
        <div className="mb-8">
          <button onClick={onBack} className="flex items-center gap-2 text-slate-400 hover:text-white transition mb-4">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
            Back to Dashboard
          </button>
          <h1 className="text-3xl font-bold text-white mb-2">Settings</h1>
          <p className="text-slate-400">Manage your API configuration and model selections</p>
        </div>

        {/* API Key Section */}
        <div className="bg-card border border-white/5 rounded-[2rem] p-8 mb-6">
          <h2 className="text-white text-xl font-bold mb-4">API Key</h2>
          <div className="relative">
            <input
              type={showApiKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Enter Gemini API Key..."
              className="w-full bg-void/50 border border-white/10 rounded-xl px-4 py-3 pr-12 text-white font-mono text-sm focus:border-white/40 outline-none"
            />
            <button onClick={() => setShowApiKey(!showApiKey)} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs font-bold uppercase">
              {showApiKey ? "Hide" : "Show"}
            </button>
          </div>
          <button 
            onClick={validateApiKey} 
            disabled={validating || !apiKey.trim()}
            className="mt-4 px-6 py-2 bg-white hover:bg-white/90 text-void rounded-xl font-semibold transition disabled:opacity-50 shadow-lg shadow-black/30"
          >
            {validating ? "Validating..." : "Validate Key & Sync"}
          </button>
          {availableRemoteModels && (
            <div className="mt-4 p-4 bg-white/5 rounded-xl">
              <p className="text-xs text-slate-500 mb-2 font-bold uppercase">Available on your account:</p>
              <div className="flex flex-wrap gap-2">
                {availableRemoteModels.slice(0, 10).map(m => (
                  <span key={m} className="px-2 py-1 bg-slate-800 rounded text-[10px] text-slate-300">{m.replace('models/', '')}</span>
                ))}
              </div>
            </div>
          )}
          {validationError && <p className="mt-2 text-white/70 text-sm">{validationError}</p>}
        </div>

        {/* Live Model Selection */}
        <div className="bg-card border border-white/10 rounded-[2rem] p-8 mb-6">
          <h2 className="text-white text-xl font-bold mb-4 flex items-center gap-2">
            Live Interaction Model
            <span className="text-[10px] bg-white/10 text-white px-2 py-0.5 rounded-full uppercase tracking-wider">Voice Capable</span>
          </h2>
          <div className="space-y-3">
            {liveModels.map((model) => (
              <button 
                key={model.id} 
                onClick={() => handleSelectLiveModel(model.id)} 
                className={`w-full text-left p-4 rounded-xl border-2 transition ${liveModel === model.id ? 'bg-white/10 border-white/40' : 'bg-void/30 border-white/10 hover:border-white/20'}`}
              >
                <div className="flex justify-between items-center">
                  <div>
                    <h3 className="text-white font-semibold">{model.name}</h3>
                    <p className="text-slate-400 text-xs">{model.description}</p>
                  </div>
                  {liveModel === model.id && <div className="w-3 h-3 bg-white rounded-full shadow-[0_0_12px_rgba(255,255,255,0.4)]" />}
                </div>
              </button>
            ))}
          </div>
          {liveModelStatus.state === 'checking' && (
            <p className="mt-4 text-slate-400 text-xs italic">{liveModelStatus.message}</p>
          )}
          {liveModelStatus.state === 'valid' && (
            <p className="mt-4 text-white/80 text-xs italic">{liveModelStatus.message}</p>
          )}
          {liveModelStatus.state === 'invalid' && (
            <p className="mt-4 text-white/70 text-xs italic">{liveModelStatus.message}</p>
          )}
          {liveModelWarning && <p className="mt-4 text-white/70 text-xs italic">{liveModelWarning}</p>}
        </div>

        {/* Analysis Model Selection */}
        <div className="bg-card border border-white/10 rounded-[2rem] p-8 mb-6">
          <h2 className="text-white text-xl font-bold mb-4">Deep Analysis Model</h2>
          <div className="space-y-3">
            {analysisModels.slice(0, 6).map((model) => (
              <button 
                key={model.id} 
                onClick={() => setAnalysisModel(model.id)} 
                className={`w-full text-left p-4 rounded-xl border-2 transition ${analysisModel === model.id ? 'bg-white/10 border-white/40' : 'bg-void/30 border-white/10 hover:border-white/20'}`}
              >
                <h3 className="text-white font-semibold">{model.name}</h3>
                <p className="text-slate-400 text-xs">{model.description}</p>
              </button>
            ))}
          </div>
        </div>

        {/* Save Actions */}
        <div className="flex items-center justify-between mt-8">
          <button onClick={onBack} className="text-slate-500 hover:text-white font-bold transition">Discard Changes</button>
          <button 
            onClick={handleSave} 
            disabled={saveStatus === 'saving' || !apiKey.trim()}
            className={`px-10 py-4 rounded-2xl font-semibold text-lg transition shadow-xl ${saveStatus === 'saved' ? 'bg-white text-void' : 'bg-white text-void hover:scale-105 active:scale-95'}`}
          >
            {saveStatus === 'saving' ? 'Applying...' : saveStatus === 'saved' ? 'Settings Applied!' : 'Apply Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}