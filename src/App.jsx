import { useState, useRef, useEffect, useCallback } from 'react'
import { PDFDocument, rgb, StandardFonts } from 'pdf-lib'
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import './App.css'

GlobalWorkerOptions.workerSrc = pdfjsWorker

function App() {
  const [pdfDoc, setPdfDoc] = useState(null)
  const [pdfBytes, setPdfBytes] = useState(null)
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages, setTotalPages] = useState(0)
  const [scale, setScale] = useState(1.5)
  const [isLoading, setIsLoading] = useState(false)
  const [fileName, setFileName] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  
  const [pageTexts, setPageTexts] = useState({})
  const [selectedTextId, setSelectedTextId] = useState(null)
  const [editedTexts, setEditedTexts] = useState({})
  const [editMode, setEditMode] = useState(false)
  
  const canvasRef = useRef(null)
  const fileInputRef = useRef(null)

  const renderPage = useCallback(async (pageNum) => {
    if (!pdfDoc) return
    
    const page = await pdfDoc.getPage(pageNum)
    const canvas = canvasRef.current
    const ctx = canvas.getContext('2d')
    
    const pixelRatio = window.devicePixelRatio || 2
    const viewport = page.getViewport({ scale: scale * pixelRatio })
    
    canvas.width = viewport.width
    canvas.height = viewport.height
    canvas.style.width = `${viewport.width / pixelRatio}px`
    canvas.style.height = `${viewport.height / pixelRatio}px`
    
    await page.render({ canvasContext: ctx, viewport }).promise
  }, [pdfDoc, scale])

  const extractPageText = useCallback(async (pdf, pageNum) => {
    const page = await pdf.getPage(pageNum)
    const textContent = await page.getTextContent()
    const viewport = page.getViewport({ scale: 1 })
    
    return textContent.items
      .filter(item => item.str !== undefined && item.str.trim() !== '')
      .map((item, idx) => {
        const tx = item.transform
        const fontSize = Math.sqrt(tx[0] * tx[0] + tx[1] * tx[1])
        return {
          id: `${pageNum}-${idx}`,
          text: item.str,
          x: tx[4],
          y: tx[5],
          width: item.width || fontSize * item.str.length * 0.5,
          height: fontSize,
          fontSize,
          fontName: item.fontName,
          page: pageNum,
          viewportHeight: viewport.height,
        }
      })
  }, [])

  const loadAllTexts = useCallback(async (pdf) => {
    const allTexts = {}
    for (let i = 1; i <= pdf.numPages; i++) {
      allTexts[i] = await extractPageText(pdf, i)
    }
    setPageTexts(allTexts)
  }, [extractPageText])

  useEffect(() => {
    if (pdfDoc) renderPage(currentPage)
  }, [pdfDoc, currentPage, scale, renderPage])

  const handleFileUpload = async (file) => {
    if (!file || file.type !== 'application/pdf') {
      alert('Please upload a valid PDF file')
      return
    }
    
    setIsLoading(true)
    setFileName(file.name)
    
    try {
      const arrayBuffer = await file.arrayBuffer()
      setPdfBytes(new Uint8Array(arrayBuffer.slice(0)))
      const pdf = await getDocument({ data: arrayBuffer.slice(0) }).promise
      
      setPdfDoc(pdf)
      setTotalPages(pdf.numPages)
      setCurrentPage(1)
      setEditedTexts({})
      setSelectedTextId(null)
      setEditMode(false)
      
      await loadAllTexts(pdf)
    } catch (error) {
      console.error('Error loading PDF:', error)
      alert('Error loading PDF: ' + error.message)
    } finally {
      setIsLoading(false)
    }
  }

  const handleDragOver = (e) => { e.preventDefault(); setIsDragging(true) }
  const handleDragLeave = () => setIsDragging(false)
  const handleDrop = (e) => {
    e.preventDefault()
    setIsDragging(false)
    if (e.dataTransfer.files[0]) handleFileUpload(e.dataTransfer.files[0])
  }

  const handleTextClick = (item, e) => {
    e.stopPropagation()
    if (!editMode) return
    setSelectedTextId(item.id)
  }

  const handleInlineChange = (id, newText, original) => {
    setEditedTexts(prev => ({
      ...prev,
      [id]: { text: newText, original }
    }))
  }

  const handleInlineKeyDown = (e) => {
    if (e.key === 'Enter' || e.key === 'Escape') {
      setSelectedTextId(null)
    }
  }

  const deleteText = (id, original) => {
    setEditedTexts(prev => ({
      ...prev,
      [id]: { text: '', deleted: true, original }
    }))
    setSelectedTextId(null)
  }

  const undoEdit = (id) => {
    setEditedTexts(prev => {
      const copy = { ...prev }
      delete copy[id]
      return copy
    })
  }

  const savePdf = async () => {
    if (!pdfBytes?.length || !Object.keys(editedTexts).length) {
      alert('No changes to save')
      return
    }
    
    setIsLoading(true)
    
    try {
      const doc = await PDFDocument.load(new Uint8Array(pdfBytes), { ignoreEncryption: true })
      const timesRoman = await doc.embedFont(StandardFonts.TimesRoman)
      const helvetica = await doc.embedFont(StandardFonts.Helvetica)
      
      const getFont = (fontName) => {
        if (!fontName) return timesRoman
        const name = fontName.toLowerCase()
        if (name.includes('helvetica') || name.includes('arial') || name.includes('sans')) {
          return helvetica
        }
        return timesRoman
      }
      
      for (const [, edit] of Object.entries(editedTexts)) {
        const orig = edit.original
        if (!orig) continue
        
        const page = doc.getPages()[orig.page - 1]
        const font = getFont(orig.fontName)
        
        // Clean text - remove special characters that WinAnsi can't encode
        const cleanText = edit.text ? edit.text.replace(/[\n\r\t\x00-\x1F\x7F-\x9F]/g, ' ').trim() : ''
        
        const coverWidth = Math.max(orig.width + 4, cleanText ? font.widthOfTextAtSize(cleanText, orig.fontSize) + 4 : orig.width + 4)
        
        page.drawRectangle({
          x: orig.x,
          y: orig.y - 2,
          width: coverWidth,
          height: orig.height + 4,
          color: rgb(1, 1, 1),
        })
        
        if (!edit.deleted && cleanText) {
          page.drawText(cleanText, {
            x: orig.x,
            y: orig.y,
            size: orig.fontSize,
            font,
            color: rgb(0.35, 0.35, 0.35), // Lighter gray to match original weight
          })
        }
      }
      
      const bytes = await doc.save()
      const blob = new Blob([bytes], { type: 'application/pdf' })
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `edited_${fileName}`
      link.click()
      URL.revokeObjectURL(link.href)
    } catch (error) {
      console.error('Error saving PDF:', error)
      alert('Error saving PDF: ' + error.message)
    } finally {
      setIsLoading(false)
    }
  }

  const currentTexts = pageTexts[currentPage] || []
  const editCount = Object.keys(editedTexts).length

  if (!pdfDoc) {
    return (
      <div className="app">
        <nav className="navbar">
          <div className="logo">PDF Editor</div>
        </nav>
        
        <main className="upload-page">
          <h1>Edit PDF Text</h1>
          <p className="subtitle">Click directly on text to edit</p>
          
          <div 
            className={`dropzone ${isDragging ? 'active' : ''}`}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            <input
              type="file"
              accept=".pdf"
              onChange={(e) => e.target.files[0] && handleFileUpload(e.target.files[0])}
              ref={fileInputRef}
              hidden
            />
            <button className="upload-btn" onClick={() => fileInputRef.current.click()}>
              Choose PDF
            </button>
            <p>or drop here</p>
          </div>
        </main>
        
        {isLoading && <div className="loader"><div className="spinner"/></div>}
      </div>
    )
  }

  return (
    <div className="app">
      <header className="toolbar">
        <button className="back-btn" onClick={() => { setPdfDoc(null); setEditedTexts({}) }}>← Back</button>
        <span className="filename">{fileName}</span>
        
        <button 
          className={`edit-btn ${editMode ? 'active' : ''}`}
          onClick={() => { setEditMode(!editMode); setSelectedTextId(null) }}
        >
          {editMode ? '✓ Editing' : '✏️ Edit'}
        </button>
        
        {editCount > 0 && <span className="badge">{editCount}</span>}
        <button className="save-btn" onClick={savePdf} disabled={!editCount}>Download</button>
      </header>

      <div className="editor">
        <div className="pdf-box">
          <canvas ref={canvasRef} />
          
          {/* Invisible click targets - only visible on hover in edit mode */}
          {editMode && currentTexts.map(item => {
            const edit = editedTexts[item.id]
            const isEdited = !!edit
            const isDeleted = edit?.deleted
            
            if (isDeleted) return null
            
            // Exact position matching PDF coordinates
            const top = (item.viewportHeight - item.y - item.fontSize * 0.85) * scale
            const left = item.x * scale
            const fs = item.fontSize * scale
            
            // If edited, show the new text with white background covering original
            // If not edited, show invisible clickable area
            return (
              <span
                key={item.id}
                className={`text-item ${isEdited ? 'edited' : ''}`}
                style={{ 
                  left, 
                  top, 
                  fontSize: fs, 
                  lineHeight: 1,
                  height: fs,
                  minWidth: item.width * scale,
                }}
                contentEditable
                suppressContentEditableWarning
                onFocus={(e) => {
                  // When focusing, if not edited yet, show the original text
                  if (!isEdited) {
                    e.target.innerText = item.text
                  }
                }}
                onBlur={(e) => {
                  const newText = e.target.innerText
                  if (newText !== item.text) {
                    handleInlineChange(item.id, newText, item)
                  } else {
                    // If unchanged, clear it back to invisible
                    if (!isEdited) {
                      e.target.innerText = ''
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    e.target.blur()
                  }
                }}
              >{isEdited ? edit.text : ''}</span>
            )
          })}
        </div>
        
        <div className="page-nav">
          <button onClick={() => setCurrentPage(p => Math.max(1, p - 1))} disabled={currentPage === 1}>◀</button>
          <span>{currentPage}/{totalPages}</span>
          <button onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))} disabled={currentPage === totalPages}>▶</button>
          <button onClick={() => setScale(s => Math.max(0.5, s - 0.25))}>−</button>
          <span>{Math.round(scale * 100)}%</span>
          <button onClick={() => setScale(s => Math.min(3, s + 0.25))}>+</button>
        </div>
      </div>

      {isLoading && <div className="loader"><div className="spinner"/></div>}
    </div>
  )
}

export default App
