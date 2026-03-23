import { useState, useRef, useEffect } from 'react';
import { GeminiLiveService } from '../services/geminiLiveService';
import { type ChatMessage, type DebateAnalysis, DebateStyle } from '../types';
import VoiceVisualizerSimple from './VoiceVisualizerSimple';
import AudioVisualizer from './AudioVisualizer';
import TranscriptDisplay from './TranscriptDisplay';

// Module-scope globals (single connection across app).
// Keep these but ensure we always clear them on failures / cleanup.
let globalConnectionLock = false;
let globalService: GeminiLiveService | null = null;

interface DebateLiveProps {
  topic: string;
  style: DebateStyle;
  durationMinutes: number;
  onAnalysisComplete: (analysis: DebateAnalysis) => void;
  onBack: () => void;
}

export default function DebateLive({
  topic,
  style,
  durationMinutes,
  onAnalysisComplete,
  onBack,
}: DebateLiveProps) {
  const [isConnected, setIsConnected] = useState<boolean>(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState<number>(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [outputAnalyser, setOutputAnalyser] = useState<AnalyserNode | null>(null);
  const [audioLevel, setAudioLevel] = useState<number>(0);
  const [isUserSpeaking, setIsUserSpeaking] = useState<boolean>(false);
  const lastVoiceAtRef = useRef<number>(0);
  const isUserSpeakingRef = useRef<boolean>(false);

  const [transcriptLines, setTranscriptLines] = useState<string[]>([]);
  const [currentSpeaker, setCurrentSpeaker] = useState<'user' | 'model' | null>(null);
  const fullTranscriptRef = useRef<string>('');

  const serviceRef = useRef<GeminiLiveService | null>(null);
  const messagesRef = useRef<ChatMessage[]>([]);
  const timerIntervalRef = useRef<number | null>(null);
  const hasConnectedRef = useRef<boolean>(false);

  // Guards / cancellation refs
  const stoppingRef = useRef<boolean>(false);
  const timeoutRef = useRef<number | null>(null);
  const isMountedRef = useRef<boolean>(true);
  const analysisCancelledRef = useRef<boolean>(false);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
      // clear any pending timeouts
      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const formatTime = (seconds: number): string => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  // Prevent double calling handleStop
  const handleStop = async () => {
    if (stoppingRef.current) return;
    stoppingRef.current = true;

    // Clear timer interval
    if (timerIntervalRef.current !== null) {
      clearInterval(timerIntervalRef.current);
      timerIntervalRef.current = null;
    }

    // Prevent further analysis results from applying if unmounted
    analysisCancelledRef.current = false;

    const currentService = serviceRef.current;
    const currentMessages = messagesRef.current;

    if (currentService) {
      try {
        await currentService.disconnect();
      } catch (err) {
        console.error('Error during disconnect:', err);
      }
    }

    // Clear global locks
    globalConnectionLock = false;
    globalService = null;

    // Trigger analysis after disconnect if we have messages
    if (currentService && currentMessages.length > 0) {
      try {
        setIsAnalyzing(true);
        const analysis = await currentService.analyzeDebate(currentMessages, topic);

        // If component unmounted or analysis cancelled, skip.
        if (!isMountedRef.current || analysisCancelledRef.current) {
          setIsAnalyzing(false);
          stoppingRef.current = false;
          return;
        }

        if (analysis === null) {
          setIsAnalyzing(false);
          setErrorMsg("No participation detected. We didn't hear you speak during this session. Please check your microphone.");
          // auto-return after 5s but keep ref so we can clear on unmount
          timeoutRef.current = window.setTimeout(() => {
            onBack();
          }, 5000);
          return;
        }

        onAnalysisComplete(analysis);
      } catch (error) {
        console.error('Failed to generate analysis:', error);
        if (isMountedRef.current) {
          setIsAnalyzing(false);
          setErrorMsg('Failed to generate analysis. Please try again.');
          timeoutRef.current = window.setTimeout(() => {
            onBack();
          }, 3000);
        }
      } finally {
        stoppingRef.current = false;
      }
    } else {
      // no messages -> just go back
      stoppingRef.current = false;
      onBack();
    }
  };

  // Initialize / connect. Re-run if topic or style change so we can reconnect cleanly.
  useEffect(() => {
    // If another global connection exists, bail.
    if (globalConnectionLock || globalService) {
      console.log('🚫 BLOCKED: Another connection is already active globally');
      return;
    }

    if (hasConnectedRef.current || serviceRef.current) {
      console.log('⚠️ Connection already initiated, skipping...');
      return;
    }

    // Check API key BEFORE acquiring lock
    const storedApiKey = localStorage.getItem('debate_master_api_key') || '';
    const envApiKey = import.meta.env.VITE_GEMINI_API_KEY || '';
    const apiKey = storedApiKey || envApiKey;

    if (!apiKey || apiKey === 'your_api_key_here') {
      setErrorMsg('API key not configured. Please go to Settings to add your Gemini API key.');
      return;
    }

    // Acquire lock only after API key validated
    globalConnectionLock = true;
    hasConnectedRef.current = true;

    // Build service with callbacks
    const service = new GeminiLiveService(
      apiKey,
      (text: string, isUser: boolean, isFinal: boolean) => {
        const role = isUser ? 'user' : 'model';

        setMessages((prev) => {
          const current = [...prev];
          const last = current[current.length - 1];

          // If last message is same role and not final, update it; otherwise push new
          if (last && last.role === role && !last.isFinal && !isFinal) {
            last.text = text;
            last.isFinal = isFinal;
            last.timestamp = Date.now();
            current[current.length - 1] = last;
          } else {
            const newMsg: ChatMessage = {
              id: `${Date.now()}-${Math.random()}`,
              role,
              text,
              timestamp: Date.now(),
              isFinal,
            };
            current.push(newMsg);
          }
          return current;
        });

        // Transcript display logic (unchanged algorithmically)
        setCurrentSpeaker((prev) => {
          if (prev !== role) {
            fullTranscriptRef.current = '';
            setTranscriptLines([]);
            return role;
          }
          return prev;
        });

        fullTranscriptRef.current += text;

        const LINE_LIMITS = [45, 30, 15];
        const words = fullTranscriptRef.current.split(' ');
        const allLines: string[] = [];
        let currentLine = '';
        let currentLineIndex = 0;

        words.forEach((word) => {
          const limitIndex = currentLineIndex % 3;
          const currentLimit = LINE_LIMITS[limitIndex] ?? 15;

          if ((currentLine + word).length > currentLimit) {
            allLines.push(currentLine.trim());
            currentLine = word + ' ';
            currentLineIndex++;
          } else {
            currentLine += word + ' ';
          }
        });
        if (currentLine.trim()) {
          allLines.push(currentLine.trim());
        }

        const totalLines = allLines.length;
        const currentCycle = Math.floor((totalLines - 1) / 3);
        const startIndex = currentCycle * 3;
        const visibleLines = allLines.slice(startIndex, startIndex + 3);

        setTranscriptLines(visibleLines);
      },
      (connected: boolean) => {
        setIsConnected(connected);
      },
      (level: number) => {
        const clamped = Math.min(100, Math.max(0, level));
        setAudioLevel(clamped);

        const now = performance.now();
        if (clamped > 8) {
          lastVoiceAtRef.current = now;
        }
        const nextSpeaking = clamped > 8 || now - lastVoiceAtRef.current <= 500;
        if (nextSpeaking !== isUserSpeakingRef.current) {
          isUserSpeakingRef.current = nextSpeaking;
          setIsUserSpeaking(nextSpeaking);
        }
      },
      (error: Error) => {
        console.error('Gemini Live Service Error:', error);
        setErrorMsg(error.message);
      }
    );

    serviceRef.current = service;
    globalService = service;

    const initConnection = async () => {
      try {
        await service.connect(topic, style);

        // Get analyser for visualization
        try {
          const analyser = service.getOutputAnalyser();
          setOutputAnalyser(analyser);
        } catch (e) {
          console.warn('No output analyser available:', e);
          setOutputAnalyser(null);
        }

        setMessages([
          {
            id: `system-${Date.now()}`,
            role: 'system',
            text: `Debate session started: ${topic}`,
            timestamp: Date.now(),
            isFinal: true,
          },
        ]);
      } catch (err) {
        console.error('Failed to connect:', err);
        if (isMountedRef.current) {
          setErrorMsg(err instanceof Error ? err.message : 'Failed to connect to Gemini Live API');
        }
        // release locks on failure
        globalConnectionLock = false;
        globalService = null;
        serviceRef.current = null;
        hasConnectedRef.current = false;
      }
    };

    void initConnection();

    // Cleanup on unmount or when topic/style change: disconnect and clear timers
    return () => {
      // prevent any late analysis from applying
      analysisCancelledRef.current = true;

      if (timerIntervalRef.current !== null) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }

      if (serviceRef.current) {
        void serviceRef.current.disconnect().catch((e) => console.warn('disconnect error', e));
        serviceRef.current = null;
      }

      globalConnectionLock = false;
      globalService = null;
      hasConnectedRef.current = false;

      if (timeoutRef.current !== null) {
        clearTimeout(timeoutRef.current);
        timeoutRef.current = null;
      }
      stoppingRef.current = false;
    };
    // reconnect when topic or style changes
  }, [topic, style]);

  // Timer effect
  useEffect(() => {
    if (!isConnected) return;

    timerIntervalRef.current = window.setInterval(() => {
      setElapsedSeconds((prev) => {
        const newElapsed = prev + 1;
        const durationSeconds = durationMinutes * 60;
        if (newElapsed >= durationSeconds) {
          void handleStop();
        }
        return newElapsed;
      });
    }, 1000);

    return () => {
      if (timerIntervalRef.current !== null) {
        clearInterval(timerIntervalRef.current);
        timerIntervalRef.current = null;
      }
    };
  }, [isConnected, durationMinutes]);

  const remainingSeconds = Math.max(0, durationMinutes * 60 - elapsedSeconds);

  if (isAnalyzing) {
    return (
      <div className="flex flex-col items-center justify-center h-screen bg-void text-white">
        <div className="mb-6">
          <svg className="w-16 h-16 text-white animate-spin" fill="none" viewBox="0 0 24 24">
            <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
            <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
          </svg>
        </div>
        <h2 className="text-2xl font-bold text-white mb-2">Generating Report</h2>
        <p className="text-slate-400 text-center max-w-md">Analyzing your debate performance and preparing detailed feedback...</p>
      </div>
    );
  }

  return (
    <div className="relative w-full h-screen bg-black overflow-hidden flex flex-col items-center justify-center font-sans selection:bg-white/20">
      <VoiceVisualizerSimple analyser={outputAnalyser} isActive={isConnected} />

      <div className={`absolute top-1/4 text-center z-10 transition-all duration-1000 pointer-events-none ${isConnected ? 'opacity-0 translate-y-[-20px]' : 'opacity-100 translate-y-0'}`}>
        <h1 className="text-5xl md:text-8xl font-thin text-white tracking-wider mix-blend-screen" style={{ textShadow: '0 0 40px rgba(255,255,255,0.3)' }}>DEBATE</h1>
        <p className="mt-4 text-white/60 text-sm md:text-lg uppercase tracking-[0.5em] font-light">{topic}</p>
      </div>

      {isConnected && (
        <div className="absolute top-[40%] left-1/2 -translate-x-1/2 -translate-y-1/2 z-15 pointer-events-none">
          <p className="text-4xl md:text-5xl font-mono font-bold text-white/90 tracking-wider" style={{ textShadow: '0 0 20px rgba(255,255,255,0.3)' }}>
            {formatTime(remainingSeconds)}
          </p>
        </div>
      )}

      {isConnected && <TranscriptDisplay lines={transcriptLines} speaker={currentSpeaker} />}

      <div className={`absolute bottom-8 left-1/2 -translate-x-1/2 z-20 transition-all duration-1000 ${isConnected ? 'opacity-0 translate-y-20 pointer-events-none' : 'opacity-100 translate-y-0'}`}>
        <p className="text-xs text-slate-400 uppercase tracking-wider">Ready to Connect</p>
      </div>

      {isConnected && (
        <>
          <div className="absolute top-0 left-0 right-0 h-20 z-30 group">
            <button onClick={handleStop} className="absolute top-6 left-1/2 -translate-x-1/2 w-12 h-12 rounded-full bg-slate-900/80 backdrop-blur-md border border-slate-700/50 hover:border-red-500/50 hover:bg-red-900/30 transition-all duration-300 flex items-center justify-center opacity-0 group-hover:opacity-100 group-hover:translate-y-0 -translate-y-20" aria-label="End debate">
              <svg className="w-6 h-6 text-slate-400 hover:text-white transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="absolute bottom-0 left-0 right-0 h-20 z-30 group">
            <button onClick={handleStop} className="absolute bottom-6 left-1/2 -translate-x-1/2 w-12 h-12 rounded-full bg-slate-900/80 backdrop-blur-md border border-slate-700/50 hover:border-red-500/50 hover:bg-red-900/30 transition-all duration-300 flex items-center justify-center opacity-0 group-hover:opacity-100 group-hover:translate-y-0 translate-y-20" aria-label="End debate">
              <svg className="w-6 h-6 text-slate-400 hover:text-white transition-colors" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          <div className="absolute bottom-6 left-6 z-30 flex items-center gap-3 px-4 py-3 rounded-full bg-white/5 backdrop-blur-md border border-white/10">
            <div className={`w-2.5 h-2.5 rounded-full ${isUserSpeaking ? 'bg-white animate-pulse' : 'bg-white/30'}`} />
            <span className="text-[10px] uppercase tracking-[0.3em] text-white/70">
              {isUserSpeaking ? 'Mic Live' : 'Listening'}
            </span>
            <AudioVisualizer level={audioLevel} isActive={isConnected} />
          </div>
        </>
      )}

      {errorMsg && (
        <div className="absolute top-6 left-1/2 -translate-x-1/2 z-40 max-w-md px-6 py-4 bg-red-500/10 backdrop-blur-md border border-red-500/20 rounded-2xl animate-in fade-in slide-in-from-top-4">
          <div className="flex items-start gap-3">
            <svg className="w-5 h-5 text-white/70 flex-shrink-0 mt-0.5 animate-pulse" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            <div className="flex-1">
              <p className="text-white font-semibold text-sm">Error</p>
              <p className="text-white/70 text-sm mt-1">{errorMsg}</p>
            </div>
            <button onClick={() => setErrorMsg(null)} className="text-white/70 hover:text-white transition" aria-label="Dismiss error">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      )}

      <div className="absolute inset-0 bg-[radial-gradient(circle_at_20%_10%,rgba(255,255,255,0.06),transparent_55%),radial-gradient(circle_at_80%_20%,rgba(255,255,255,0.04),transparent_50%)] opacity-70 pointer-events-none"></div>
    </div>
  );
}
