import React, { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';

const PALETTE = ['#eef1f6', '#1a1a1a', '#ff6a5f', '#ffd23d', '#5eeacf', '#8b5cf6'];

function App() {
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraStatus, setCameraStatus] = useState('idle'); // 'idle' | 'loading' | 'active' | 'error'
  const [cameraError, setCameraError] = useState('');
  const [activeTool, setActiveTool] = useState('pen');
  const [activeColor, setActiveColor] = useState(PALETTE[0]);
  const [brushSize, setBrushSize] = useState(4);
  const [handDetected, setHandDetected] = useState(false);
  const [cursorPos, setCursorPos] = useState({ x: -100, y: -100 });
  const [isDrawing, setIsDrawing] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [lastVoiceCmd, setLastVoiceCmd] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const actionsRef = useRef({});

  const videoRef = useRef(null);
  const skeletonCanvasRef = useRef(null);
  const bgCanvasRef = useRef(null);
  const drawCanvasRef = useRef(null);
  const previewCanvasRef = useRef(null);
  const streamRef = useRef(null);
  const animFrameRef = useRef(null);
  const handsRef = useRef(null);
  
  // Drawing state
  const lastPoint = useRef(null);
  const strokeStart = useRef(null);
  const isStrokingRef = useRef(false);

  // History for Undo/Redo
  const undoStack = useRef([]);
  const redoStack = useRef([]);

  const saveState = useCallback(() => {
    if (!drawCanvasRef.current) return;
    const dataUrl = drawCanvasRef.current.toDataURL();
    undoStack.current.push(dataUrl);
    if (undoStack.current.length > 25) undoStack.current.shift();
    redoStack.current = []; // Clear redo stack on new action
  }, []);

  const restoreState = useCallback((dataUrl) => {
    const ctx = drawCanvasRef.current?.getContext('2d');
    if (!ctx || !dataUrl) return;
    const img = new Image();
    img.onload = () => {
      ctx.clearRect(0, 0, drawCanvasRef.current.width, drawCanvasRef.current.height);
      ctx.drawImage(img, 0, 0);
    };
    img.src = dataUrl;
  }, []);

  const handleUndo = () => {
    if (undoStack.current.length === 0) return;
    const current = drawCanvasRef.current.toDataURL();
    redoStack.current.push(current);
    const previous = undoStack.current.pop();
    restoreState(previous);
  };

  const handleRedo = () => {
    if (redoStack.current.length === 0) return;
    const current = drawCanvasRef.current.toDataURL();
    undoStack.current.push(current);
    const next = redoStack.current.pop();
    restoreState(next);
  };

  // Dwell click refs
  const dwellTargetRef = useRef(null);
  const dwellStartRef = useRef(0);
  const lastClickTimeRef = useRef(0);

  // Setup camera & mediapipe
  useEffect(() => {
    if (!cameraActive) {
      // Stop everything when camera is turned off
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
      if (handsRef.current) {
        handsRef.current.close();
        handsRef.current = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
      setHandDetected(false);
      setCameraStatus('idle');
      setCameraError('');
      return;
    }

    let cancelled = false;
    setCameraStatus('loading');
    setCameraError('');

    const waitForMediaPipe = (retries = 20) => new Promise((resolve, reject) => {
      const check = (n) => {
        if (window.Hands) return resolve();
        if (n <= 0) return reject(new Error('MediaPipe scripts not loaded. Check your internet connection.'));
        setTimeout(() => check(n - 1), 500);
      };
      check(retries);
    });

    const startCamera = async () => {
      try {
        // 1. Wait for MediaPipe to be available on window
        await waitForMediaPipe();
        if (cancelled) return;

        // 2. Get webcam stream using native getUserMedia
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: 640, height: 480, facingMode: 'user' },
          audio: false
        });
        if (cancelled) { stream.getTracks().forEach(t => t.stop()); return; }

        streamRef.current = stream;
        const video = videoRef.current;
        video.srcObject = stream;
        video.onloadedmetadata = () => video.play();

        // 3. Init MediaPipe Hands
        const hands = new window.Hands({
          locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
        });
        hands.setOptions({
          maxNumHands: 1,
          modelComplexity: 1,
          minDetectionConfidence: 0.65,
          minTrackingConfidence: 0.55
        });

        hands.onResults((results) => {
          if (cancelled) return;
          const skeletonCtx = skeletonCanvasRef.current?.getContext('2d');
          if (!skeletonCtx || !skeletonCanvasRef.current) return;
          skeletonCtx.clearRect(0, 0, skeletonCanvasRef.current.width, skeletonCanvasRef.current.height);

          if (results.multiHandLandmarks && results.multiHandLandmarks.length > 0) {
            setHandDetected(true);
            const landmarks = results.multiHandLandmarks[0];

            // Draw skeleton on PiP (mirrored)
            const mirroredLandmarks = landmarks.map(p => ({ x: 1 - p.x, y: p.y, z: p.z }));
            if (window.drawConnectors && window.HAND_CONNECTIONS) {
              window.drawConnectors(skeletonCtx, mirroredLandmarks, window.HAND_CONNECTIONS, { color: '#5eeacf', lineWidth: 2 });
            }
            if (window.drawLandmarks) {
              window.drawLandmarks(skeletonCtx, mirroredLandmarks, { color: '#ff6a5f', radius: 2 });
            }

            // Hand state logic
            const indexFingerTip = landmarks[8];
            const middleFingerTip = landmarks[12];
            const indexFingerMcp = landmarks[5];
            const isIndexUp = indexFingerTip.y < indexFingerMcp.y;
            const isMiddleUp = middleFingerTip.y < landmarks[9].y;

            // Map to screen coords
            const nx = Math.max(0, Math.min(1, (1 - indexFingerTip.x - 0.1) / 0.8));
            const ny = Math.max(0, Math.min(1, (indexFingerTip.y - 0.1) / 0.8));
            const screenX = nx * window.innerWidth;
            const screenY = ny * window.innerHeight;

            setCursorPos(prev => ({
              x: prev.x === -100 ? screenX : prev.x + (screenX - prev.x) * 0.4,
              y: prev.y === -100 ? screenY : prev.y + (screenY - prev.y) * 0.4
            }));

            if (isIndexUp && !isMiddleUp) {
              setIsDrawing(true);
              if (dwellTargetRef.current) {
                dwellTargetRef.current.style.setProperty('--dwell-progress', '0%');
                dwellTargetRef.current = null;
              }
            } else {
              setIsDrawing(false);
              if (isIndexUp && isMiddleUp) {
                const overEl = document.elementFromPoint(screenX, screenY);
                const target = overEl ? overEl.closest('.dwell-target') : null;
                if (target !== dwellTargetRef.current) {
                  if (dwellTargetRef.current) dwellTargetRef.current.style.setProperty('--dwell-progress', '0%');
                  dwellTargetRef.current = target;
                  dwellStartRef.current = performance.now();
                } else if (target) {
                  const now = performance.now();
                  if (now - lastClickTimeRef.current > 1000) {
                    const elapsed = now - dwellStartRef.current;
                    const progress = Math.min(100, (elapsed / 800) * 100);
                    target.style.setProperty('--dwell-progress', `${progress}%`);
                    if (elapsed >= 800) {
                      target.click();
                      target.style.setProperty('--dwell-progress', '0%');
                      lastClickTimeRef.current = now;
                      dwellStartRef.current = now + 1000;
                    }
                  }
                }
              } else {
                if (dwellTargetRef.current) {
                  dwellTargetRef.current.style.setProperty('--dwell-progress', '0%');
                  dwellTargetRef.current = null;
                }
              }
            }
          } else {
            setHandDetected(false);
            setIsDrawing(false);
            if (dwellTargetRef.current) {
              dwellTargetRef.current.style.setProperty('--dwell-progress', '0%');
              dwellTargetRef.current = null;
            }
          }
        });

        handsRef.current = hands;

        // 4. Run detection loop using requestAnimationFrame (no Camera class needed)
        const detectLoop = async () => {
          if (cancelled) return;
          const video = videoRef.current;
          if (video && video.readyState >= 2 && !video.paused) {
            try { await hands.send({ image: video }); } catch (e) {}
          }
          animFrameRef.current = requestAnimationFrame(detectLoop);
        };

        // Wait for video to be ready before starting loop
        const onCanPlay = () => {
          if (!cancelled) {
            setCameraStatus('active');
            detectLoop();
          }
        };
        if (video.readyState >= 2) {
          onCanPlay();
        } else {
          video.addEventListener('canplay', onCanPlay, { once: true });
        }

      } catch (err) {
        if (cancelled) return;
        console.error('Camera error:', err);
        let msg = 'Could not start camera.';
        if (err.name === 'NotAllowedError') msg = 'Camera permission denied. Allow camera access in your browser and try again.';
        else if (err.name === 'NotFoundError') msg = 'No camera found. Please connect a webcam.';
        else if (err.name === 'NotReadableError') msg = 'Camera is in use by another app. Close it and try again.';
        else if (err.message) msg = err.message;
        setCameraError(msg);
        setCameraStatus('error');
        setCameraActive(false);
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
      if (handsRef.current) {
        handsRef.current.close();
        handsRef.current = null;
      }
    };
  }, [cameraActive]);

  // Drawing Logic
  useEffect(() => {
    const drawCtx = drawCanvasRef.current?.getContext('2d');
    const previewCtx = previewCanvasRef.current?.getContext('2d');
    if (!drawCtx || !drawCanvasRef.current || !previewCtx) return;

    // Determine canvas scaling
    const canvasRect = drawCanvasRef.current.getBoundingClientRect();
    const scaleX = drawCanvasRef.current.width / canvasRect.width;
    const scaleY = drawCanvasRef.current.height / canvasRect.height;

    // Ensure cursor is within bounds
    const isOverCanvas = 
      cursorPos.x >= canvasRect.left && cursorPos.x <= canvasRect.right &&
      cursorPos.y >= canvasRect.top && cursorPos.y <= canvasRect.bottom;

    if (isDrawing && isOverCanvas) {
      const x = (cursorPos.x - canvasRect.left) * scaleX;
      const y = (cursorPos.y - canvasRect.top) * scaleY;

      if (!isStrokingRef.current) {
        saveState();
        isStrokingRef.current = true;
        strokeStart.current = { x, y };
        lastPoint.current = { x, y };
        previewCtx.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
      }

      if (activeTool === 'pen' || activeTool === 'highlight' || activeTool === 'eraser') {
        drawCtx.save();
        drawCtx.lineCap = 'round';
        drawCtx.lineJoin = 'round';
        drawCtx.lineWidth = activeTool === 'highlight' ? brushSize * 4 : (activeTool === 'eraser' ? brushSize * 6 : brushSize);
        drawCtx.strokeStyle = activeTool === 'eraser' ? '#000' : activeColor;
        
        if (activeTool === 'highlight') {
          drawCtx.globalCompositeOperation = 'multiply';
          drawCtx.globalAlpha = 0.5;
        } else if (activeTool === 'eraser') {
          drawCtx.globalCompositeOperation = 'destination-out';
        } else {
          drawCtx.globalCompositeOperation = 'source-over';
          drawCtx.globalAlpha = 1.0;
        }

        drawCtx.beginPath();
        drawCtx.moveTo(lastPoint.current.x, lastPoint.current.y);
        drawCtx.lineTo(x, y);
        drawCtx.stroke();
        drawCtx.restore();
      } else if (activeTool === 'underline' || activeTool === 'circle' || activeTool === 'rect') {
        previewCtx.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
        previewCtx.save();
        previewCtx.strokeStyle = activeColor;
        previewCtx.lineWidth = brushSize;
        previewCtx.setLineDash(activeTool === 'underline' ? [15, 10] : []);
        previewCtx.beginPath();
        
        if (activeTool === 'underline') {
          previewCtx.moveTo(strokeStart.current.x, strokeStart.current.y);
          previewCtx.lineTo(x, strokeStart.current.y);
        } else if (activeTool === 'circle') {
          const radius = Math.sqrt(Math.pow(x - strokeStart.current.x, 2) + Math.pow(y - strokeStart.current.y, 2));
          previewCtx.arc(strokeStart.current.x, strokeStart.current.y, radius, 0, 2 * Math.PI);
        } else if (activeTool === 'rect') {
          previewCtx.rect(strokeStart.current.x, strokeStart.current.y, x - strokeStart.current.x, y - strokeStart.current.y);
        }
        
        previewCtx.stroke();
        previewCtx.restore();
      }

      lastPoint.current = { x, y };
    } else {
      if (isStrokingRef.current) {
        if ((activeTool === 'underline' || activeTool === 'circle' || activeTool === 'rect') && lastPoint.current && strokeStart.current) {
          drawCtx.save();
          drawCtx.strokeStyle = activeColor;
          drawCtx.lineWidth = brushSize;
          drawCtx.beginPath();
          
          if (activeTool === 'underline') {
            drawCtx.moveTo(strokeStart.current.x, strokeStart.current.y);
            drawCtx.lineTo(lastPoint.current.x, strokeStart.current.y);
          } else if (activeTool === 'circle') {
            const radius = Math.sqrt(Math.pow(lastPoint.current.x - strokeStart.current.x, 2) + Math.pow(lastPoint.current.y - strokeStart.current.y, 2));
            drawCtx.arc(strokeStart.current.x, strokeStart.current.y, radius, 0, 2 * Math.PI);
          } else if (activeTool === 'rect') {
            drawCtx.rect(strokeStart.current.x, strokeStart.current.y, lastPoint.current.x - strokeStart.current.x, lastPoint.current.y - strokeStart.current.y);
          }
          
          drawCtx.stroke();
          drawCtx.restore();
          previewCtx.clearRect(0, 0, previewCanvasRef.current.width, previewCanvasRef.current.height);
        }
        isStrokingRef.current = false;
        lastPoint.current = null;
        strokeStart.current = null;
      }
    }
  }, [cursorPos, isDrawing, activeTool, activeColor, brushSize, saveState]);


  const handleClear = () => {
    saveState();
    const ctx = drawCanvasRef.current?.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, drawCanvasRef.current.width, drawCanvasRef.current.height);
    }
  };

  const handleDownload = () => {
    const canvas = drawCanvasRef.current;
    if (!canvas) return;
    const link = document.createElement('a');
    link.download = 'aircanvas-board.png';
    link.href = canvas.toDataURL();
    link.click();
  };

  // Mouse / Touch Fallback handlers
  const handlePointerDown = (e) => {
    // Only handle if camera drawing is not currently active
    if (handDetected) return; 
    setIsDrawing(true);
    setCursorPos({ x: e.clientX, y: e.clientY });
    e.target.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e) => {
    if (!isDrawing || handDetected) return;
    setCursorPos({ x: e.clientX, y: e.clientY });
  };

  const handlePointerUp = (e) => {
    if (handDetected) return;
    setIsDrawing(false);
    e.target.releasePointerCapture(e.pointerId);
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    const bgCtx = bgCanvasRef.current?.getContext('2d');
    if (!bgCtx || !bgCanvasRef.current) return;
    
    const W = bgCanvasRef.current.width;
    const H = bgCanvasRef.current.height;

    const drawContain = (source, sw, sh) => {
      bgCtx.clearRect(0, 0, W, H);
      bgCtx.fillStyle = '#fbfaf6';
      bgCtx.fillRect(0, 0, W, H);
      const scale = Math.min(W/sw, H/sh);
      const dw = sw*scale, dh = sh*scale;
      const dx = (W-dw)/2, dy = (H-dh)/2;
      bgCtx.drawImage(source, dx, dy, dw, dh);
    };

    if (file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        drawContain(img, img.width, img.height);
        URL.revokeObjectURL(url);
      };
      img.src = url;
    } else if (file.type === 'application/pdf') {
      try {
        if (!window.pdfjsLib) throw new Error('pdf.js unavailable');
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
        const buf = await file.arrayBuffer();
        const pdf = await window.pdfjsLib.getDocument({data: buf}).promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({scale: 2});
        
        const offCanvas = document.createElement('canvas');
        offCanvas.width = viewport.width;
        offCanvas.height = viewport.height;
        await page.render({canvasContext: offCanvas.getContext('2d'), viewport}).promise;
        
        drawContain(offCanvas, offCanvas.width, offCanvas.height);
      } catch (err) {
        console.error(err);
        alert("Couldn't preview that PDF.");
      }
    }
    e.target.value = ''; // Reset input
  };

  useEffect(() => {
    actionsRef.current = {
      handleClear,
      handleUndo,
      handleRedo,
      setActiveTool,
      handleDownload,
      setActiveColor,
      setBrushSize
    };
  });

  const recognitionRef = useRef(null);
  const shouldListenRef = useRef(false);

  // ── Build SpeechRecognition instance ONCE on mount ──────────────────────────
  useEffect(() => {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return; // unsupported browser

    const rec = new SR();
    rec.continuous = false;      // single-shot: fires onend after each phrase
    rec.interimResults = false;
    rec.lang = 'en-US';
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      const cmd = event.results[event.results.length - 1][0].transcript.trim().toLowerCase();
      console.log('🎤 Voice:', cmd);
      setLastVoiceCmd(cmd);
      setTimeout(() => setLastVoiceCmd(''), 2500);

      const a = actionsRef.current;
      // Tools
      if      (cmd.includes('pen') || cmd.includes('draw'))                        a.setActiveTool('pen');
      else if (cmd.includes('highlight'))                                           a.setActiveTool('highlight');
      else if (cmd.includes('underline') || cmd.includes('line'))                  a.setActiveTool('underline');
      else if (cmd.includes('circle'))                                              a.setActiveTool('circle');
      else if (cmd.includes('rectangle') || cmd.includes('square') || cmd.includes('box')) a.setActiveTool('rect');
      else if (cmd.includes('erase'))                                               a.setActiveTool('eraser');
      // Actions
      else if (cmd.includes('clear') || cmd.includes('clean'))                     a.handleClear();
      else if (cmd.includes('undo'))                                                a.handleUndo();
      else if (cmd.includes('redo'))                                                a.handleRedo();
      else if (cmd.includes('save') || cmd.includes('download') || cmd.includes('export')) a.handleDownload();
      else if (cmd.includes('bigger') || cmd.includes('larger') || cmd.includes('increase'))  a.setBrushSize(p => Math.min(24, p + 3));
      else if (cmd.includes('smaller') || cmd.includes('thinner') || cmd.includes('decrease')) a.setBrushSize(p => Math.max(1, p - 3));

      // Colors (checked separately so "red pen" works)
      if      (cmd.includes('black'))                       a.setActiveColor(PALETTE[1]);
      else if (cmd.includes('red'))                         a.setActiveColor(PALETTE[2]);
      else if (cmd.includes('yellow'))                      a.setActiveColor(PALETTE[3]);
      else if (cmd.includes('cyan') || cmd.includes('blue')) a.setActiveColor(PALETTE[4]);
      else if (cmd.includes('purple'))                      a.setActiveColor(PALETTE[5]);
      else if (cmd.includes('white'))                       a.setActiveColor(PALETTE[0]);
    };

    rec.onerror = (e) => {
      if (e.error === 'not-allowed') {
        setIsListening(false);
        setVoiceError('Microphone permission denied. Allow mic access and try again.');
      } else if (e.error === 'network') {
        setVoiceError('Voice needs internet access to Google speech servers. Check your connection.');
      }
      // 'aborted' and 'no-speech' are normal — ignore silently
    };

    rec.onend = () => {
      // Auto-restart only if we should still be listening, with a safe gap
      if (shouldListenRef.current) {
        setTimeout(() => {
          if (shouldListenRef.current && recognitionRef.current) {
            try { recognitionRef.current.start(); } catch (_) {}
          }
        }, 600);
      }
    };

    recognitionRef.current = rec;

    return () => {
      shouldListenRef.current = false;
      try { rec.abort(); } catch (_) {}
      recognitionRef.current = null;
    };
  }, []); // create only once

  // ── Start / stop based on isListening toggle ─────────────────────────────────
  useEffect(() => {
    const rec = recognitionRef.current;
    if (!rec) {
      if (isListening) {
        setVoiceError('Voice recognition not supported. Use Chrome or Edge.');
        setIsListening(false);
      }
      return;
    }
    setVoiceError('');
    if (isListening) {
      shouldListenRef.current = true;
      try { rec.start(); } catch (_) {}   // already running is fine — catch ignores it
    } else {
      shouldListenRef.current = false;
      try { rec.abort(); } catch (_) {}
    }
  }, [isListening]);

  return (
    <div className="app-container">
      {/* Camera error toast */}
      {cameraError && (
        <div style={{
          position: 'fixed', top: '80px', left: '50%', transform: 'translateX(-50%)',
          background: 'rgba(255,80,80,0.15)', border: '1px solid #ff6a5f',
          backdropFilter: 'blur(12px)', borderRadius: '12px',
          padding: '12px 20px', color: '#ff6a5f', zIndex: 9999,
          maxWidth: '480px', textAlign: 'center', fontSize: '14px'
        }}>
          ⚠️ {cameraError}
          <button onClick={() => setCameraError('')} style={{
            marginLeft: '12px', background: 'none', border: 'none',
            color: '#ff6a5f', cursor: 'pointer', fontWeight: 'bold'
          }}>✕</button>
        </div>
      )}

      {/* Header */}
      <header className="header glass-panel">
        <div className="brand">
          <div className="logo-mark">AC</div>
          <div className="brand-text">
            <h1>AirCanvas</h1>
            <p>Point to draw. No touch required.</p>
          </div>
        </div>
        <div className="header-actions">
          <div className="status-pill glass-panel">
            <span className={`status-dot ${handDetected ? 'active' : cameraStatus === 'loading' ? 'loading' : ''}`}></span>
            <span>
              {handDetected ? 'Hand Detected' :
               cameraStatus === 'loading' ? 'Starting camera...' :
               cameraStatus === 'active' ? 'Looking for hand...' :
               cameraStatus === 'error' ? 'Camera error' : 'Camera Off'}
            </span>
          </div>
          <button 
            className={`btn ${isListening ? '' : 'primary'}`}
            onClick={() => { setIsListening(!isListening); setVoiceError(''); }}
            style={{ 
              backgroundColor: isListening ? 'rgba(255,106,95,0.2)' : '',
              borderColor: voiceError ? '#ff6a5f' : isListening ? 'var(--accent-coral)' : '',
              color: isListening ? 'var(--accent-coral)' : '',
              position: 'relative'
            }}
          >
            {isListening ? '🔴 Listening...' : '🎤 Voice'}
            {lastVoiceCmd && (
              <span style={{
                position: 'absolute', top: '-30px', left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(94,234,207,0.15)', border: '1px solid var(--accent-cyan)',
                borderRadius: '8px', padding: '3px 10px', fontSize: '11px',
                color: 'var(--accent-cyan)', whiteSpace: 'nowrap',
                backdropFilter: 'blur(8px)', pointerEvents: 'none'
              }}>
                🎙 "{lastVoiceCmd}"
              </span>
            )}
            {voiceError && !lastVoiceCmd && (
              <span style={{
                position: 'absolute', top: '-30px', left: '50%',
                transform: 'translateX(-50%)',
                background: 'rgba(255,80,80,0.15)', border: '1px solid #ff6a5f',
                borderRadius: '8px', padding: '3px 10px', fontSize: '10px',
                color: '#ff6a5f', whiteSpace: 'nowrap',
                backdropFilter: 'blur(8px)', pointerEvents: 'none',
                maxWidth: '280px', textAlign: 'center'
              }}>
                ⚠️ {voiceError}
              </span>
            )}
          </button>
          <button 
            className={`btn ${cameraActive ? '' : 'primary'}`}
            onClick={() => setCameraActive(!cameraActive)}
            disabled={cameraStatus === 'loading'}
            style={{ opacity: cameraStatus === 'loading' ? 0.6 : 1 }}
          >
            {cameraStatus === 'loading' ? '⏳ Starting...' : cameraActive ? '⏹ Stop Camera' : '📷 Enable Camera'}
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <div className="workspace">
        {/* Sidebar */}
        <aside className="sidebar glass-panel">
          
          <div className="tool-group">
            <span className="tool-label">Tools</span>
            <div className="tool-grid">
              <button className={`tool-btn dwell-target ${activeTool === 'pen' ? 'active' : ''}`} onClick={() => setActiveTool('pen')}>
                <span className="tool-icon">✒️</span>
                Pen
              </button>
              <button className={`tool-btn dwell-target ${activeTool === 'highlight' ? 'active' : ''}`} onClick={() => setActiveTool('highlight')}>
                <span className="tool-icon">🖍️</span>
                Highlight
              </button>
              <button className={`tool-btn dwell-target ${activeTool === 'underline' ? 'active' : ''}`} onClick={() => setActiveTool('underline')}>
                <span className="tool-icon">➖</span>
                Line
              </button>
              <button className={`tool-btn dwell-target ${activeTool === 'circle' ? 'active' : ''}`} onClick={() => setActiveTool('circle')}>
                <span className="tool-icon">⭕</span>
                Circle
              </button>
              <button className={`tool-btn dwell-target ${activeTool === 'rect' ? 'active' : ''}`} onClick={() => setActiveTool('rect')}>
                <span className="tool-icon">⬜</span>
                Box
              </button>
              <button className={`tool-btn dwell-target ${activeTool === 'eraser' ? 'active' : ''}`} onClick={() => setActiveTool('eraser')}>
                <span className="tool-icon">🧽</span>
                Eraser
              </button>
            </div>
          </div>

          {activeTool !== 'eraser' && (
            <div className="tool-group">
              <span className="tool-label">Color</span>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {PALETTE.map(c => (
                  <button 
                    key={c}
                    className="dwell-target"
                    onClick={() => setActiveColor(c)}
                    style={{ 
                      width: '24px', height: '24px', borderRadius: '50%', backgroundColor: c, 
                      border: activeColor === c ? '2px solid var(--accent-cyan)' : '2px solid transparent',
                      boxShadow: c === '#1a1a1a' ? '0 0 0 1px rgba(255,255,255,0.2)' : 'none'
                    }}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="tool-group">
            <span className="tool-label">Size</span>
            <input 
              type="range" 
              min="1" max="24" 
              value={brushSize} 
              onChange={(e) => setBrushSize(parseInt(e.target.value))}
              style={{ accentColor: 'var(--accent-cyan)' }}
            />
          </div>

          <div className="tool-group">
            <span className="tool-label">History</span>
            <div className="tool-grid">
              <button className="tool-btn dwell-target" onClick={handleUndo}>
                <span className="tool-icon">↶</span> Undo
              </button>
              <button className="tool-btn dwell-target" onClick={handleRedo}>
                <span className="tool-icon">↷</span> Redo
              </button>
            </div>
          </div>

          <div className="tool-group" style={{ marginTop: 'auto' }}>
            <span className="tool-label">File</span>
            <label className="btn primary dwell-target" style={{ cursor: 'pointer' }}>
              ⤴ Upload Image/PDF
              <input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} onChange={handleFileUpload} />
            </label>
            <button className="btn dwell-target" onClick={handleDownload} style={{ marginTop: '8px' }}>⬇ Download PNG</button>
            <button className="btn dwell-target" onClick={handleClear} style={{ marginTop: '8px' }}>🗑 Clear Canvas</button>
          </div>

          {/* Voice Commands Reference */}
          {isListening && (
            <div className="voice-help glass-panel">
              <div className="voice-help-title">🎤 Voice Commands</div>
              <div className="voice-section-label">🖊 Tools</div>
              <div className="voice-chips">
                <span className="vchip">"pen"</span>
                <span className="vchip">"highlight"</span>
                <span className="vchip">"line"</span>
                <span className="vchip">"circle"</span>
                <span className="vchip">"box"</span>
                <span className="vchip">"erase"</span>
              </div>
              <div className="voice-section-label">🎨 Colors</div>
              <div className="voice-chips">
                <span className="vchip" style={{background:'rgba(238,241,246,0.15)'}}>white</span>
                <span className="vchip" style={{background:'rgba(26,26,26,0.5)'}}>black</span>
                <span className="vchip" style={{background:'rgba(255,106,95,0.3)'}}>red</span>
                <span className="vchip" style={{background:'rgba(255,210,61,0.3)'}}>yellow</span>
                <span className="vchip" style={{background:'rgba(94,234,207,0.3)'}}>cyan</span>
                <span className="vchip" style={{background:'rgba(139,92,246,0.3)'}}>purple</span>
              </div>
              <div className="voice-section-label">⚙️ Actions</div>
              <div className="voice-chips">
                <span className="vchip">"undo"</span>
                <span className="vchip">"redo"</span>
                <span className="vchip">"clear"</span>
                <span className="vchip">"save"</span>
                <span className="vchip">"bigger"</span>
                <span className="vchip">"smaller"</span>
              </div>
            </div>
          )}
        </aside>

        {/* Stage */}
        <main className="stage">
          <div 
            className="canvas-container"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
          >
            <canvas id="bg-canvas" className="canvas-layer" ref={bgCanvasRef} width={1920} height={1080}></canvas>
            <canvas id="draw-canvas" className="canvas-layer" ref={drawCanvasRef} width={1920} height={1080}></canvas>
            <canvas id="preview-canvas" className="canvas-layer" ref={previewCanvasRef} width={1920} height={1080}></canvas>
          </div>

          {/* Camera PIP */}
          {cameraActive && (
            <div className="camera-pip glass-panel">
              <div className="camera-pip-inner">
                <video ref={videoRef} autoPlay playsInline muted></video>
                <canvas ref={skeletonCanvasRef} width={640} height={480}></canvas>
                <div className="pip-tag">TRACKING</div>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* Air Cursor */}
      {cameraActive && (
        <div 
          className={`air-cursor ${handDetected ? 'active' : ''} ${isDrawing ? 'drawing' : ''}`}
          style={{ left: cursorPos.x, top: cursorPos.y }}
        ></div>
      )}
    </div>
  );
}

export default App;
