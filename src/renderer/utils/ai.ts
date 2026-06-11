export type Message = { role: 'user' | 'ai'; text: string };

export function getAIConfig() {
  return {
    openRouterKey: localStorage.getItem('openrouter_key') || '',
    provider: (localStorage.getItem('ai_provider') || 'ollama') as 'ollama' | 'openrouter',
    ollamaModel: localStorage.getItem('ollama_model') || 'llama3',
    openRouterModel: localStorage.getItem('openrouter_model') || 'openai/gpt-3.5-turbo'
  };
}

export async function generateChatResponse(
  history: Message[], 
  onChunk: (text: string) => void
): Promise<void> {
  const config = getAIConfig();
  if (config.provider === 'ollama') {
    return generateOllamaResponse(history, onChunk, config);
  } else {
    return generateOpenRouterResponse(history, onChunk, config);
  }
}

async function generateOllamaResponse(history: Message[], onChunk: (text: string) => void, config: ReturnType<typeof getAIConfig>) {
  const prompt = history.map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`).join('\n') + '\nAssistant: ';
  
  try {
    const response = await fetch('http://localhost:11434/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.ollamaModel,
        prompt: prompt,
        stream: true
      })
    });

    if (!response.ok) throw new Error("Ollama connection failed");
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const data = JSON.parse(line);
          if (data.response) onChunk(data.response);
        } catch (e) {
          console.error("Failed to parse Ollama chunk", e);
        }
      }
    }
  } catch (error) {
    onChunk(`[Error: Make sure Ollama is running locally and model '${config.ollamaModel}' is pulled. Or change your provider in Settings.]`);
  }
}

async function generateOpenRouterResponse(history: Message[], onChunk: (text: string) => void, config: ReturnType<typeof getAIConfig>) {
  if (!config.openRouterKey) {
    onChunk("[Error: No OpenRouter API Key configured. Please add it in Settings.]");
    return;
  }

  const messages = history.map(m => ({
    role: m.role === 'ai' ? 'assistant' : 'user',
    content: m.text
  }));

  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${config.openRouterKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'http://localhost:5173',
        'X-Title': 'Cargo Browser'
      },
      body: JSON.stringify({
        model: config.openRouterModel,
        messages: messages,
        stream: true
      })
    });

    if (!response.ok) throw new Error("OpenRouter request failed");
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      
      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n').filter(line => line.trim().startsWith('data: '));
      
      for (const line of lines) {
        const dataStr = line.replace(/^data: /, '').trim();
        if (dataStr === '[DONE]') continue;
        
        try {
          const data = JSON.parse(dataStr);
          if (data.choices?.[0]?.delta?.content) {
            onChunk(data.choices[0].delta.content);
          }
        } catch (e) {
          console.error("Failed to parse OpenRouter chunk", e);
        }
      }
    }
  } catch (error) {
    onChunk(`[Error: OpenRouter connection failed]`);
  }
}
