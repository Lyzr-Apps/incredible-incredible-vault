import { useState, useRef, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Badge } from '@/components/ui/badge'
import { Upload, Send, AlertCircle, FileText, Loader2 } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import parseLLMJson from '@/utils/jsonParser'

// Types
interface UploadedDocument {
  id: string
  name: string
  content: string
  type: string
}

interface SourceReference {
  document_name: string
  snippet: string
  confidence: number
}

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  sources?: SourceReference[]
  metadata?: {
    processing_time?: string
    documents_searched?: number
    chunks_retrieved?: number
    relevance_score?: number
  }
}

interface AgentResponse {
  result: string
  document_grounded: boolean
  source_references: SourceReference[]
  conversation_context: string
  metadata: {
    processing_time: string
    documents_searched: number
    chunks_retrieved: number
    relevance_score: number
  }
}

// Utility: Generate random ID
function generateId() {
  return Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15)
}

// Utility: Extract text from files
async function extractTextFromFile(file: File): Promise<string> {
  if (file.type === 'text/plain') {
    return file.text()
  } else if (file.type === 'application/pdf') {
    // Simple PDF text extraction (basic support)
    const arrayBuffer = await file.arrayBuffer()
    const text = new TextDecoder().decode(arrayBuffer)
    // Extract readable text from PDF binary
    const matches = text.match(/BT[\s\S]*?ET/g) || []
    return matches
      .join(' ')
      .replace(/[^\w\s]/g, ' ')
      .substring(0, 50000) // Limit size
  } else if (
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    // Simple DOCX text extraction
    const arrayBuffer = await file.arrayBuffer()
    const text = new TextDecoder().decode(arrayBuffer)
    const matches = text.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []
    return matches
      .map((m) => m.replace(/<[^>]*>/g, ''))
      .join(' ')
      .substring(0, 50000)
  }
  return ''
}

// Utility: Call AI Agent
async function callAIAgent(message: string, documents: UploadedDocument[], agentId: string): Promise<AgentResponse | null> {
  if (documents.length === 0) {
    return {
      result: 'Please upload documents first to ask questions about them.',
      document_grounded: false,
      source_references: [],
      conversation_context: 'No documents loaded',
      metadata: {
        processing_time: '0s',
        documents_searched: 0,
        chunks_retrieved: 0,
        relevance_score: 0,
      },
    }
  }

  const documentContext = documents.map((doc) => `[${doc.name}]\n${doc.content}`).join('\n\n---\n\n')
  const systemPrompt = `You are a document analysis assistant. Answer questions based ONLY on the provided documents.
If the question cannot be answered from the documents, politely decline and suggest what additional material would help.

IMPORTANT: You MUST respond with ONLY valid JSON in this exact format, no other text:
{
  "result": "your conversational answer here",
  "document_grounded": true/false,
  "source_references": [
    {
      "document_name": "filename.ext",
      "snippet": "relevant quote from document",
      "confidence": 0.85
    }
  ],
  "conversation_context": "brief summary of what was discussed",
  "metadata": {
    "processing_time": "1.2s",
    "documents_searched": 3,
    "chunks_retrieved": 5,
    "relevance_score": 0.92
  }
}`

  const fullMessage = `Documents:\n${documentContext}\n\nUser Question: ${message}`

  try {
    const response = await fetch('https://agent-prod.studio.lyzr.ai/v3/inference/chat/', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': 'sk-default-obhGvAo6gG9YT9tu6ChjyXLqnw7TxSGY',
      },
      body: JSON.stringify({
        user_id: generateId() + '@doc.chat',
        agent_id: agentId,
        session_id: generateId(),
        message: fullMessage,
      }),
    })

    if (!response.ok) {
      throw new Error(`API error: ${response.status}`)
    }

    const data = await response.json()
    const responseText = data.response || data.message || JSON.stringify(data)

    // Parse JSON response from agent
    const parsed = parseLLMJson(responseText, {
      result: 'Unable to process your question. Please try again.',
      document_grounded: false,
      source_references: [],
      conversation_context: 'Error processing response',
      metadata: {
        processing_time: '0s',
        documents_searched: 0,
        chunks_retrieved: 0,
        relevance_score: 0,
      },
    })

    return parsed as AgentResponse
  } catch (error) {
    console.error('Agent error:', error)
    return {
      result: 'Error communicating with the agent. Please try again.',
      document_grounded: false,
      source_references: [],
      conversation_context: 'Error',
      metadata: {
        processing_time: '0s',
        documents_searched: 0,
        chunks_retrieved: 0,
        relevance_score: 0,
      },
    }
  }
}

// Main App Component
function App() {
  const [documents, setDocuments] = useState<UploadedDocument[]>([])
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([])
  const [inputValue, setInputValue] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ [key: string]: number }>({})
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<HTMLDivElement>(null)

  const AGENT_ID = '68fb953ca39d463331e03213'

  // Scroll to bottom of chat
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollIntoView({ behavior: 'smooth' })
    }
  }, [chatHistory])

  // Handle file uploads
  async function handleFileUpload(files: FileList) {
    setError(null)
    const newDocs: UploadedDocument[] = []

    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const fileId = generateId()

      // Validate file type
      const validTypes = ['text/plain', 'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']
      if (!validTypes.includes(file.type)) {
        setError(`Invalid file type: ${file.name}. Please upload PDF, DOCX, or TXT files.`)
        continue
      }

      // Update progress
      setUploadProgress((prev) => ({ ...prev, [fileId]: 0 }))

      try {
        // Simulate progress
        setUploadProgress((prev) => ({ ...prev, [fileId]: 50 }))
        const content = await extractTextFromFile(file)
        setUploadProgress((prev) => ({ ...prev, [fileId]: 100 }))

        if (content.length === 0) {
          setError(`Could not extract text from ${file.name}`)
          continue
        }

        newDocs.push({
          id: fileId,
          name: file.name,
          content: content,
          type: file.type,
        })

        // Clear progress after delay
        setTimeout(() => {
          setUploadProgress((prev) => {
            const updated = { ...prev }
            delete updated[fileId]
            return updated
          })
        }, 1000)
      } catch (err) {
        console.error(`Error processing ${file.name}:`, err)
        setError(`Error processing ${file.name}`)
      }
    }

    if (newDocs.length > 0) {
      setDocuments((prev) => [...prev, ...newDocs])
    }
  }

  // Handle drag and drop
  function handleDragOver(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (dragRef.current) {
      dragRef.current.classList.add('border-blue-500', 'bg-blue-50')
    }
  }

  function handleDragLeave(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (dragRef.current) {
      dragRef.current.classList.remove('border-blue-500', 'bg-blue-50')
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault()
    e.stopPropagation()
    if (dragRef.current) {
      dragRef.current.classList.remove('border-blue-500', 'bg-blue-50')
    }
    if (e.dataTransfer.files) {
      handleFileUpload(e.dataTransfer.files)
    }
  }

  // Handle message send
  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault()

    if (!inputValue.trim()) return
    if (documents.length === 0) {
      setError('Please upload documents first')
      return
    }

    const userMessage: ChatMessage = {
      id: generateId(),
      role: 'user',
      content: inputValue,
    }

    setChatHistory((prev) => [...prev, userMessage])
    setInputValue('')
    setIsLoading(true)
    setError(null)

    try {
      const response = await callAIAgent(inputValue, documents, AGENT_ID)

      if (response) {
        const assistantMessage: ChatMessage = {
          id: generateId(),
          role: 'assistant',
          content: response.result,
          sources: response.source_references,
          metadata: response.metadata,
        }
        setChatHistory((prev) => [...prev, assistantMessage])
      }
    } catch (err) {
      console.error('Error:', err)
      setError('Failed to get response from agent')
    } finally {
      setIsLoading(false)
    }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-slate-100 flex flex-col">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 shadow-sm">
        <div className="max-w-6xl mx-auto px-4 py-6 flex justify-between items-center">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Document Chat</h1>
            <p className="text-sm text-slate-500 mt-1">Ask questions about your uploaded documents</p>
          </div>
          <Button
            onClick={() => fileInputRef.current?.click()}
            className="gap-2 bg-blue-600 hover:bg-blue-700"
            disabled={isLoading}
          >
            <Upload className="w-4 h-4" />
            Upload Documents
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".txt,.pdf,.docx"
            onChange={(e) => e.target.files && handleFileUpload(e.target.files)}
            className="hidden"
          />
        </div>
      </header>

      {/* Main Content */}
      <div className="flex-1 max-w-6xl mx-auto w-full grid grid-cols-1 lg:grid-cols-4 gap-4 p-4">
        {/* Sidebar - Document List */}
        <div className="lg:col-span-1">
          <Card className="h-full flex flex-col">
            <div className="p-4 border-b border-slate-200">
              <h2 className="font-semibold text-slate-900">
                Documents
                {documents.length > 0 && <Badge className="ml-2 bg-blue-100 text-blue-900">{documents.length}</Badge>}
              </h2>
            </div>
            <ScrollArea className="flex-1 p-4">
              {documents.length === 0 ? (
                <p className="text-sm text-slate-500">No documents uploaded yet</p>
              ) : (
                <div className="space-y-2">
                  {documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="p-2 bg-slate-50 rounded border border-slate-200 text-sm text-slate-700 flex items-start gap-2"
                    >
                      <FileText className="w-4 h-4 mt-0.5 flex-shrink-0 text-slate-400" />
                      <span className="truncate">{doc.name}</span>
                    </div>
                  ))}
                </div>
              )}
            </ScrollArea>
          </Card>
        </div>

        {/* Main Chat Area */}
        <div className="lg:col-span-3 flex flex-col">
          {/* Upload Area or Chat */}
          {documents.length === 0 ? (
            <Card className="flex-1 flex items-center justify-center p-8 mb-4">
              <div
                ref={dragRef}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                className="text-center w-full border-2 border-dashed border-slate-300 rounded-lg p-12 transition-colors cursor-pointer hover:border-blue-400"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="w-12 h-12 text-slate-400 mx-auto mb-4" />
                <h3 className="text-lg font-semibold text-slate-900 mb-2">Upload Your Documents</h3>
                <p className="text-slate-500 mb-4">Drag and drop PDF, DOCX, or TXT files here</p>
                <Button variant="outline">Select Files</Button>
              </div>
            </Card>
          ) : (
            <>
              {/* Chat Messages */}
              <Card className="flex-1 flex flex-col mb-4 bg-white">
                <ScrollArea className="flex-1 p-6">
                  <div className="space-y-4">
                    {chatHistory.length === 0 && (
                      <div className="text-center text-slate-500 py-12">
                        <p className="text-sm">Start a conversation by asking a question about your documents</p>
                      </div>
                    )}
                    {chatHistory.map((msg) => (
                      <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                        <div
                          className={`max-w-xs lg:max-w-md xl:max-w-lg px-4 py-3 rounded-lg ${
                            msg.role === 'user'
                              ? 'bg-blue-600 text-white rounded-br-none'
                              : 'bg-slate-100 text-slate-900 rounded-bl-none'
                          }`}
                        >
                          <p className="text-sm">{msg.content}</p>

                          {/* Source References */}
                          {msg.sources && msg.sources.length > 0 && (
                            <div className="mt-3 pt-3 border-t border-slate-300">
                              <p className="text-xs font-semibold mb-2 opacity-75">Sources:</p>
                              {msg.sources.map((source, idx) => (
                                <div
                                  key={idx}
                                  className={`text-xs mb-2 p-2 rounded ${
                                    msg.role === 'user'
                                      ? 'bg-blue-700 bg-opacity-50'
                                      : 'bg-slate-200'
                                  }`}
                                >
                                  <p className="font-semibold opacity-90">{source.document_name}</p>
                                  <p className="opacity-75 italic">"{source.snippet.substring(0, 100)}..."</p>
                                  <p className="text-xs opacity-60">
                                    Confidence: {(source.confidence * 100).toFixed(0)}%
                                  </p>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Metadata */}
                          {msg.metadata && (
                            <div className="mt-2 pt-2 border-t border-slate-300 text-xs opacity-60">
                              <p>⏱ {msg.metadata.processing_time} • 📄 {msg.metadata.documents_searched} docs</p>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                    {isLoading && (
                      <div className="flex justify-start">
                        <div className="bg-slate-100 text-slate-900 px-4 py-3 rounded-lg rounded-bl-none flex items-center gap-2">
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span className="text-sm">Analyzing documents...</span>
                        </div>
                      </div>
                    )}
                    <div ref={scrollRef} />
                  </div>
                </ScrollArea>
              </Card>
            </>
          )}

          {/* Error Alert */}
          {error && (
            <Alert className="mb-4 bg-red-50 border-red-200 text-red-900">
              <AlertCircle className="w-4 h-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}

          {/* Input Bar */}
          {documents.length > 0 && (
            <Card className="bg-white">
              <form onSubmit={handleSendMessage} className="p-4 flex gap-3">
                <Input
                  value={inputValue}
                  onChange={(e) => setInputValue(e.target.value)}
                  placeholder="Ask a question about your documents..."
                  disabled={isLoading}
                  className="flex-1"
                />
                <Button
                  type="submit"
                  disabled={isLoading || !inputValue.trim()}
                  className="gap-2 bg-blue-600 hover:bg-blue-700"
                >
                  {isLoading ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  Send
                </Button>
              </form>
            </Card>
          )}
        </div>
      </div>
    </div>
  )
}

export default App
