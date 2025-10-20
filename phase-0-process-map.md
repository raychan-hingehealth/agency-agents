# Phase 0: Process Map - Book AI Tool
*Due: October 25, 2024*

## System Process Flow

```mermaid
graph TD
    A[User Uploads Book] --> B{File Validation}
    B -->|Valid| C[Text Extraction]
    B -->|Invalid| D[Error Message]
    
    C --> E[Text Preprocessing]
    E --> F[Chunk Creation]
    F --> G[Generate Embeddings]
    G --> H[Store in Vector DB]
    
    H --> I[Book Ready for Queries]
    
    I --> J[User Asks Question]
    J --> K[Query Embedding]
    K --> L[Vector Similarity Search]
    L --> M[Retrieve Top-K Chunks]
    M --> N[Assemble Context]
    N --> O[Generate Answer with GPT]
    O --> P[Return Answer + Sources]
```

## Detailed Process Specifications

### 1. Book Upload Process
**Input**: PDF/EPUB/TXT file (up to 50MB)
**Process**:
1. Validate file format and size
2. Extract text using appropriate parser
3. Clean extracted text (remove headers/footers)
4. Extract metadata (title, author, chapters)
**Output**: Clean text + metadata
**Time**: 10-30 seconds for 200 pages
**Error Handling**: Corrupt file, unsupported format, size limit

### 2. Chunking Process
**Input**: Clean text + metadata
**Process**:
1. Split by sentence boundaries first
2. Combine sentences into ~1200 token chunks
3. Create 200 token overlap between chunks
4. Preserve paragraph/section boundaries when possible
5. Attach metadata to each chunk (page, chapter, position)
**Output**: Array of chunks with metadata
**Critical**: Never break mid-sentence

### 3. Embedding Generation
**Input**: Text chunks
**Process**:
1. Batch chunks (25 per API call)
2. Call OpenAI text-embedding-ada-002
3. Handle rate limits with exponential backoff
4. Track progress for user feedback
**Output**: Vector embeddings (1536 dimensions)
**Cost**: ~$0.0065 for 200-page book
**Time**: 30-60 seconds total

### 4. Vector Storage
**Input**: Embeddings + metadata
**Process**:
1. Connect to vector database
2. Create index if not exists
3. Upsert vectors with metadata
4. Create namespace/collection per book
**Output**: Indexed vectors ready for search
**Storage**: ~10MB for 200-page book

### 5. Query Processing
**Input**: User question (text)
**Process**:
1. Generate embedding for question
2. Search vector database (cosine similarity)
3. Retrieve top 5 most similar chunks
4. Re-rank if needed (optional for MVP)
**Output**: Relevant text chunks
**Time**: <500ms

### 6. Answer Generation
**Input**: Question + Retrieved chunks
**Process**:
1. Assemble context (max 3000 tokens)
2. Create prompt with context + question
3. Call GPT-3.5-turbo
4. Parse response and extract answer
5. Add source citations (page numbers)
**Output**: Answer with sources
**Time**: 1-3 seconds

## Data Flow Diagram

```
Book File (PDF)
    ↓
[Text Extraction] → Clean Text
    ↓
[Chunking Engine] → Chunks: [{text, page, chapter}, ...]
    ↓
[OpenAI Embeddings] → Vectors: [[0.1, -0.3, ...], ...]
    ↓
[Vector Database] → Indexed & Stored
    ↓
Ready for Queries
    ↓
User Question → [Embed] → Query Vector
    ↓
[Similarity Search] → Top-K Chunks
    ↓
[Context Assembly] → Prompt
    ↓
[GPT-3.5] → Answer
    ↓
Answer + Page Citations
```

## Component Specifications

### Document Processor
- **Input Formats**: PDF (priority), TXT, EPUB (optional)
- **Libraries**: PyPDF2 or pdfplumber for PDF
- **Output**: UTF-8 text, maintain structure
- **Metadata**: Track page numbers, sections

### Text Chunker
- **Strategy**: Recursive character splitter
- **Size**: 1200 tokens (measured by tiktoken)
- **Overlap**: 200 tokens
- **Boundaries**: Respect sentence/paragraph breaks

### Embedding Service
- **Model**: text-embedding-ada-002
- **Batch Size**: 25 chunks
- **Retry Logic**: 3 attempts with backoff
- **Error Handling**: Log failed chunks for retry

### Vector Database Interface
- **Operations**: Upsert, search, delete
- **Metadata Fields**: page, chapter, position, book_id
- **Search Method**: Cosine similarity
- **Result Count**: Configurable top-k (default 5)

### Query Engine
- **Context Window**: 3000 tokens max
- **Prompt Template**: 
```
Context: {retrieved_chunks}
Question: {user_question}
Instructions: Answer based only on the context provided. Cite page numbers.
```
- **Model**: GPT-3.5-turbo (GPT-4 optional)

## API Endpoints Design

```python
POST /books/upload
  Input: file (multipart/form-data)
  Output: { book_id, status, page_count }

POST /books/{book_id}/process
  Input: { chunk_size?, overlap? }
  Output: { status, chunks_created, embedding_status }

POST /books/{book_id}/query
  Input: { question, top_k?, use_gpt4? }
  Output: { answer, sources: [{page, text}], confidence }

GET /books/{book_id}/status
  Output: { upload_status, processing_status, ready }

DELETE /books/{book_id}
  Output: { deleted: true }
```

## Database Schema

### Books Table
```sql
CREATE TABLE books (
  id UUID PRIMARY KEY,
  title VARCHAR(255),
  author VARCHAR(255),
  page_count INTEGER,
  upload_date TIMESTAMP,
  process_status VARCHAR(50),
  file_hash VARCHAR(64)
);
```

### Chunks Table (if using Supabase)
```sql
CREATE TABLE chunks (
  id UUID PRIMARY KEY,
  book_id UUID REFERENCES books(id),
  content TEXT,
  page_number INTEGER,
  chapter VARCHAR(255),
  position INTEGER,
  embedding vector(1536)
);
```

## Configuration Requirements

### Environment Variables
```env
OPENAI_API_KEY=sk-...
PINECONE_API_KEY=...
PINECONE_ENVIRONMENT=...
VECTOR_DB_TYPE=pinecone|supabase
SUPABASE_URL=... (if using Supabase)
SUPABASE_KEY=... (if using Supabase)
MAX_FILE_SIZE=52428800  # 50MB
DEFAULT_CHUNK_SIZE=1200
DEFAULT_OVERLAP=200
```

## Performance Targets

| Metric | Target | Acceptable |
|--------|--------|------------|
| PDF Processing | 1 page/sec | 0.5 page/sec |
| Embedding Generation | 100 chunks/min | 50 chunks/min |
| Query Response | <2 sec | <5 sec |
| Retrieval Accuracy | 80% | 70% |
| Answer Relevance | 85% | 75% |

## Error Handling Matrix

| Error Type | User Message | System Action |
|------------|--------------|---------------|
| File too large | "File exceeds 50MB limit" | Reject upload |
| Invalid format | "Unsupported file format" | Show supported formats |
| API rate limit | "Processing queued" | Implement backoff |
| No results found | "No relevant information found" | Suggest rephrase |
| OpenAI error | "Temporary service issue" | Retry with backoff |

## Testing Strategy for Phase 0

### Test Book Selection
- Use "Alice in Wonderland" (public domain, ~100 pages)
- Known content for validation
- Create 20 test questions with expected answers

### Test Cases
1. **Upload**: Valid PDF, invalid format, oversized file
2. **Chunking**: Verify no mid-sentence breaks
3. **Retrieval**: Known passage retrieval
4. **Q&A**: Factual questions, quote requests, summary requests

## Success Criteria for Phase 0 Completion

✅ Process map reviewed and approved
✅ Architecture diagram complete
✅ Tech stack decision finalized
✅ Development environment setup
✅ Test data identified
✅ Cost analysis documented
✅ API design reviewed
✅ Database schema defined

---
*This process map is your blueprint for the MVP. Any deviations should be documented with reasoning.*