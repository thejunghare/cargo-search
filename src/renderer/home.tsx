import { render } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import { generateChatResponse, Message } from './utils/ai';
import { account, fetchChatHistory, saveChatMessage, ID } from './utils/appwrite';
import './styles/global.css';

function Home() {
  const [user, setUser] = useState<{name: string, email: string, $id: string} | null>(null);
  const [mode, setMode] = useState<'search' | 'chat'>('search');
  const [input, setInput] = useState('');
  const [chatHistory, setChatHistory] = useState<Message[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const chatEndRef = useRef<HTMLDivElement>(null);

  const [showLogin, setShowLogin] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  const [showSettings, setShowSettings] = useState(false);
  const [aiProvider, setAiProvider] = useState(localStorage.getItem('ai_provider') || 'ollama');
  const [openRouterKey, setOpenRouterKey] = useState(localStorage.getItem('openrouter_key') || '');
  const [openRouterModel, setOpenRouterModel] = useState(localStorage.getItem('openrouter_model') || 'openai/gpt-3.5-turbo');
  const [ollamaModel, setOllamaModel] = useState(localStorage.getItem('ollama_model') || 'llama3');
  const [availableOllamaModels, setAvailableOllamaModels] = useState<string[]>([]);

  const saveSettings = () => {
    localStorage.setItem('ai_provider', aiProvider);
    localStorage.setItem('openrouter_key', openRouterKey);
    localStorage.setItem('openrouter_model', openRouterModel);
    localStorage.setItem('ollama_model', ollamaModel);
    setShowSettings(false);
  };

  useEffect(() => {
    if (showSettings && aiProvider === 'ollama') {
      fetch('http://localhost:11434/api/tags')
        .then(res => res.json())
        .then(data => {
          if (data && data.models) {
            const models = data.models.map((m: any) => m.name);
            setAvailableOllamaModels(models);
            if (!models.includes(ollamaModel) && models.length > 0) {
              setOllamaModel(models[0]);
            }
          }
        })
        .catch(() => {
          setAvailableOllamaModels([]);
        });
    }
  }, [showSettings, aiProvider]);

  useEffect(() => {
    // Check real Appwrite session on mount
    account.get().then(async (u) => {
      setUser(u);
      // Fetch history if logged in
      const history = await fetchChatHistory(u.$id);
      setChatHistory(history);
    }).catch(() => {
      setUser(null);
      // Fallback to local storage if not using appwrite yet
      const saved = localStorage.getItem('mock_chat_history');
      if (saved) setChatHistory(JSON.parse(saved));
    });
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [chatHistory, isTyping]);

  const submitLogin = async (e: Event, isSignUp: boolean) => {
    e.preventDefault();
    if (!loginEmail || !loginPassword) return;
    
    setIsLoggingIn(true);
    setLoginError('');

    try {
      if (isSignUp) {
        // Explicitly create account first
        await account.create(ID.unique(), loginEmail, loginPassword, loginEmail.split('@')[0]);
        await account.createEmailPasswordSession(loginEmail, loginPassword);
      } else {
        // Just login
        await account.createEmailPasswordSession(loginEmail, loginPassword);
      }
      
      const u = await account.get();
      setUser(u);
      
      try {
        const history = await fetchChatHistory(u.$id);
        setChatHistory(history);
      } catch (historyErr) {
        console.warn("Failed to fetch history, might be a missing collection or permissions issue:", historyErr);
      }
      
      setShowLogin(false);
      setLoginEmail('');
      setLoginPassword('');
    } catch (error: any) {
      setLoginError(`Appwrite Error: ${error.message} (${error.type || error.code})`);
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await account.deleteSession('current');
    } catch(e) {}
    setUser(null);
    setMode('search');
  };

  const handleSubmit = async (e: Event) => {
    e.preventDefault();
    const val = input.trim();
    if (!val) return;
    
    if (mode === 'search') {
      const isUrl = /^https?:\/\//i.test(val) || /^[\w-]+\.\w+/i.test(val);
      const targetUrl = isUrl 
          ? (val.startsWith('http') ? val : `https://${val}`) 
          : `https://www.google.com/search?q=${encodeURIComponent(val)}`;
      window.location.href = targetUrl;
    } else {
      // Chat mode
      const userMsg: Message = { role: 'user', text: val };
      const newHistory = [...chatHistory, userMsg];
      setChatHistory(newHistory);
      setInput('');
      setIsTyping(true);

      // Save to Appwrite if logged in, else localStorage
      if (user) {
        saveChatMessage(user.$id, userMsg);
      } else {
        localStorage.setItem('mock_chat_history', JSON.stringify(newHistory));
      }

      // Create an empty AI message to stream into
      setChatHistory(prev => [...prev, { role: 'ai', text: '' }]);
      
      let fullAiText = '';
      await generateChatResponse(newHistory, (chunk) => {
        setIsTyping(false);
        fullAiText += chunk;
        setChatHistory(prev => {
          const updated = [...prev];
          const lastIndex = updated.length - 1;
          if (updated[lastIndex].role === 'ai') {
            updated[lastIndex].text = fullAiText;
          }
          return updated;
        });
      });
      setIsTyping(false);

      // Save AI response to DB once finished
      if (user && fullAiText) {
        saveChatMessage(user.$id, { role: 'ai', text: fullAiText });
      } else if (!user) {
        localStorage.setItem('mock_chat_history', JSON.stringify([...newHistory, { role: 'ai', text: fullAiText }]));
      }
    }
  };

  return (
    <div className="h-screen w-full flex flex-col items-center justify-center relative overflow-hidden bg-white dark:bg-[#1a1b1e] text-neutral-800 dark:text-neutral-200 font-sans">
      
      {/* Top Nav (Auth & Mode Toggles) */}
      <div className="absolute top-0 w-full p-6 flex justify-between items-center z-20">
        <div></div> {/* Spacer */}
        <div className="flex gap-4 items-center">
          <button onClick={() => setShowSettings(true)} className="text-sm font-medium text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors">
            ⚙️ Settings
          </button>
          {user ? (
            <button onClick={handleLogout} className="text-sm font-medium text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors">
              Logout ({user.name})
            </button>
          ) : (
            <button onClick={() => setShowLogin(true)} className="text-sm font-medium text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-200 transition-colors">
              Login
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col items-center justify-center w-full max-w-3xl mx-auto px-6 z-10 transition-all duration-300">
        
        {mode === 'search' ? (
          <div className="w-full flex flex-col items-center animate-in fade-in duration-300 mb-8">
            <h1 className="text-4xl sm:text-5xl font-bold tracking-tight mb-8">🚂🚋🚋</h1>
          </div>
        ) : (
          <div className="w-full flex-1 flex flex-col pt-24 pb-4 overflow-y-auto no-scrollbar animate-in fade-in duration-300">
            {chatHistory.length === 0 ? (
              <div className="m-auto text-center space-y-4">
                <h1 className="text-4xl font-bold tracking-tight mb-4 opacity-50 grayscale">🚂🚋🚋</h1>
                <p className="text-neutral-500 text-sm">Cargo AI</p>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {chatHistory.map((msg, i) => (
                  <div key={i} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] rounded-2xl px-4 py-2 text-sm ${
                      msg.role === 'user' 
                        ? 'bg-neutral-800 text-white dark:bg-neutral-200 dark:text-black' 
                        : 'bg-neutral-100 dark:bg-neutral-800/50 text-neutral-800 dark:text-neutral-200'
                    }`}>
                      {msg.text}
                    </div>
                  </div>
                ))}
                {isTyping && (
                  <div className="flex justify-start">
                    <div className="bg-neutral-100 dark:bg-neutral-800/50 rounded-2xl px-4 py-3 flex gap-1 items-center h-[36px]">
                      <div className="w-1.5 h-1.5 rounded-full bg-neutral-400 animate-bounce" />
                      <div className="w-1.5 h-1.5 rounded-full bg-neutral-400 animate-bounce" style={{animationDelay: '150ms'}} />
                      <div className="w-1.5 h-1.5 rounded-full bg-neutral-400 animate-bounce" style={{animationDelay: '300ms'}} />
                    </div>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
            )}
          </div>
        )}

        {/* Input Area */}
        <form onSubmit={handleSubmit} className="w-full flex flex-col items-center relative">
            <input 
                type="text" 
                value={input}
                onInput={(e) => setInput((e.target as HTMLInputElement).value)}
                className={`mx-auto w-full max-w-[550px] p-3 text-center border-2 border-transparent rounded-full outline-none transition-all duration-300 bg-neutral-100 dark:bg-neutral-800/50 text-neutral-800 dark:text-neutral-200 focus:bg-white dark:focus:bg-neutral-800 focus:border-neutral-200 dark:focus:border-neutral-700 shadow-sm focus:shadow-md ${mode === 'chat' && chatHistory.length > 0 ? 'text-left px-6' : ''}`}
                placeholder={mode === 'search' ? "Where to?" : "Ask Cargo AI..."}
                autoComplete="off"
                autoFocus
            />

            {/* Mode Toggle Switch */}
            <div className="mt-6 flex bg-neutral-100 dark:bg-neutral-800/50 rounded-full p-1 border border-black/5 dark:border-white/5 transition-opacity duration-300">
              <button 
                type="button"
                onClick={() => setMode('search')}
                className={`px-4 py-1 rounded-full text-xs font-semibold transition-all ${mode === 'search' ? 'bg-white dark:bg-neutral-700 shadow text-neutral-900 dark:text-white' : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-300'}`}
              >
                Search
              </button>
              <button 
                type="button"
                onClick={() => user ? setMode('chat') : setShowLogin(true)}
                className={`px-4 py-1 rounded-full text-xs font-semibold transition-all ${mode === 'chat' ? 'bg-white dark:bg-neutral-700 shadow text-neutral-900 dark:text-white' : 'text-neutral-500 hover:text-neutral-800 dark:hover:text-neutral-300'}`}
              >
                AI {user ? '' : '🔒'}
              </button>
            </div>
        </form>
      </div>

      {/* AI Settings Modal */}
      {showSettings && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-neutral-900 w-full max-w-sm rounded-2xl shadow-2xl p-6 border border-neutral-200 dark:border-neutral-800">
            <h2 className="text-xl font-bold mb-1">AI Settings</h2>
            <p className="text-sm text-neutral-500 mb-6">Configure your preferred AI provider.</p>
            
            <div className="flex flex-col gap-4">
              <div>
                <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">Provider</label>
                <select 
                  value={aiProvider}
                  onChange={(e) => setAiProvider((e.target as HTMLSelectElement).value)}
                  className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                >
                  <option value="ollama">Local (Ollama)</option>
                  <option value="openrouter">Cloud (OpenRouter)</option>
                </select>
              </div>

              {aiProvider === 'ollama' ? (
                <div>
                  <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">Ollama Model</label>
                  {availableOllamaModels.length > 0 ? (
                    <select 
                      value={ollamaModel}
                      onChange={e => setOllamaModel((e.target as HTMLSelectElement).value)}
                      className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                    >
                      {availableOllamaModels.map(m => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  ) : (
                    <>
                      <input 
                        type="text" 
                        value={ollamaModel}
                        onInput={e => setOllamaModel((e.target as HTMLInputElement).value)}
                        className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                        placeholder="e.g. llama3, mistral"
                      />
                      <p className="text-[10px] text-orange-500 mt-1">Warning: Could not fetch models from Ollama at localhost:11434. Is it running?</p>
                    </>
                  )}
                </div>
              ) : (
                <>
                  <div>
                    <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">OpenRouter API Key</label>
                    <input 
                      type="password" 
                      value={openRouterKey}
                      onInput={e => setOpenRouterKey((e.target as HTMLInputElement).value)}
                      className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                      placeholder="sk-or-v1-..."
                    />
                  </div>
                  <div>
                    <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">Model ID</label>
                    <input 
                      type="text" 
                      value={openRouterModel}
                      onInput={e => setOpenRouterModel((e.target as HTMLInputElement).value)}
                      className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                      placeholder="openai/gpt-3.5-turbo"
                    />
                  </div>
                </>
              )}
              
              <div className="flex justify-end gap-2 mt-4">
                <button 
                  type="button" 
                  onClick={() => setShowSettings(false)}
                  className="px-4 py-2 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button 
                  type="button" 
                  onClick={saveSettings}
                  className="px-4 py-2 text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 rounded-lg transition-colors"
                >
                  Save Configuration
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Login Modal */}
      {showLogin && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/20 dark:bg-black/40 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white dark:bg-neutral-900 w-full max-w-sm rounded-2xl shadow-2xl p-6 border border-neutral-200 dark:border-neutral-800">
            <h2 className="text-xl font-bold mb-1">Sign In to Cargo</h2>
            <p className="text-sm text-neutral-500 mb-6">Enter your details to sync chat history.</p>
            
            <form className="flex flex-col gap-4">
              {loginError && <div className="p-3 text-xs bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 rounded-lg break-words">{loginError}</div>}
              
              <div>
                <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">Email</label>
                <input 
                  type="email" 
                  value={loginEmail}
                  onInput={e => setLoginEmail((e.target as HTMLInputElement).value)}
                  className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  placeholder="you@example.com"
                  required
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-neutral-500 uppercase tracking-wider mb-1 block">Password</label>
                <input 
                  type="password" 
                  value={loginPassword}
                  onInput={e => setLoginPassword((e.target as HTMLInputElement).value)}
                  className="w-full p-2.5 bg-neutral-100 dark:bg-neutral-800 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-sm"
                  placeholder="Minimum 8 characters"
                  required
                  minLength={8}
                />
              </div>
              
              <div className="flex flex-col gap-2 mt-2">
                <div className="flex gap-2">
                  <button 
                    type="button" 
                    onClick={() => setShowLogin(false)}
                    className="flex-1 px-4 py-2.5 text-sm font-medium text-neutral-600 dark:text-neutral-400 hover:bg-neutral-100 dark:hover:bg-neutral-800 rounded-lg transition-colors"
                  >
                    Cancel
                  </button>
                  <button 
                    type="button" 
                    disabled={isLoggingIn}
                    onClick={(e) => submitLogin(e, false)}
                    className="flex-1 px-4 py-2.5 text-sm font-medium bg-blue-600 text-white hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50 flex items-center justify-center"
                  >
                    {isLoggingIn ? <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : 'Log In'}
                  </button>
                </div>
                <button 
                  type="button" 
                  disabled={isLoggingIn}
                  onClick={(e) => submitLogin(e, true)}
                  className="w-full px-4 py-2 text-sm font-medium text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded-lg transition-colors disabled:opacity-50"
                >
                  Create New Account
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

render(<Home />, document.getElementById('app')!);
