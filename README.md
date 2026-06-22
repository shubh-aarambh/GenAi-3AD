# NotebookLM Better

NotebookLM Better is a Retrieval-Augmented Generation (RAG) backend application that allows users to upload documents (PDF/TXT), process them into vector embeddings, and chat with them using the Groq API.

## Features
- **Fast Chat Responses**: Uses `llama-3.1-8b-instant` via the Groq API for lightning-fast inference.
- **Document Ingestion**: Upload PDFs or text files to be chunked and embedded.
- **Vector Database**: Uses Qdrant for storing and retrieving vector embeddings.
- **Web Search Fallback**: Automatically falls back to Tavily or DuckDuckGo web search if the document doesn't contain the answer.

## Prerequisites

You need the following API keys to run this application:
- **Groq API Key**: For chat and text generation.
- **OpenRouter API Key** (or OpenAI Key): For generating text embeddings (as Groq does not currently provide an embedding model).
- **Qdrant DB Details**: A Qdrant URL and API key.
- **Tavily API Key**: (Optional) For advanced web search fallback.

## Installation

1. Clone the repository and install the dependencies:
   ```bash
   npm install
   ```

2. Configure your environment variables. Copy the example environment file and fill in your keys:
   ```bash
   cp .env.example .env
   ```
   Ensure `.env` contains:
   ```env
   QDRANT_URL=your_qdrant_db_url
   QDRANT_API_KEY=your_qdrant_api_key
   TAVILY_API_KEY=your_tavily_api_key
   PORT=3000
   OPENROUTER_API_KEY=your_openrouter_key_for_embeddings
   GROQ_API_KEY=your_groq_api_key_for_chat
   ```

## Running the Server

Start the development server:
```bash
npm start
```
The server will run on `http://localhost:3000`.

## API Endpoints

- **`POST /api/upload`**: Upload a document (`document` form-data) to index it into Qdrant.
- **`POST /api/chat`**: Chat with an indexed document using `collectionName` and `query`. Returns Server-Sent Events (SSE) stream of the response.
