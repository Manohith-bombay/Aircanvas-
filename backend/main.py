from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional

app = FastAPI(title="AirCanvas API")

# Configure CORS for Vite frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Adjust for production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class StrokeSegment(BaseModel):
    points: list[dict[str, float]]
    color: str
    width: float

class LoginRequest(BaseModel):
    email: str
    password: str

class LoginResponse(BaseModel):
    token: str
    user: dict

@app.get("/")
def read_root():
    return {"message": "AirCanvas Backend API is running"}

@app.post("/auth/login")
async def login(req: LoginRequest):
    """
    Simple auth endpoint — accepts any credentials for this personal tool.
    Returns a mock token so the frontend can proceed.
    """
    return {
        "token": "aircanvas-local-token",
        "user": {
            "email": req.email,
            "name": req.email.split("@")[0]
        }
    }

@app.post("/auth/register")
async def register(req: LoginRequest):
    """Accept any registration for this personal tool."""
    return {
        "token": "aircanvas-local-token",
        "user": {
            "email": req.email,
            "name": req.email.split("@")[0]
        }
    }

@app.post("/recognize")
async def recognize_handwriting(segment: StrokeSegment):
    """
    Placeholder endpoint for handwriting recognition (Phase 3).
    Receives stroke coordinates, runs ML inference, and returns recognized text.
    """
    # TODO: Implement TrOCR / CNN-BiLSTM inference here
    return {"recognized_text": "Sample Text", "confidence": 0.99}

# WebSocket for real-time collaboration (Phase 5)
class ConnectionManager:
    def __init__(self):
        self.active_connections: list[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        self.active_connections.remove(websocket)

    async def broadcast(self, message: dict):
        for connection in self.active_connections:
            await connection.send_json(message)

manager = ConnectionManager()

@app.websocket("/ws/board/{board_id}")
async def websocket_endpoint(websocket: WebSocket, board_id: str):
    await manager.connect(websocket)
    try:
        while True:
            data = await websocket.receive_json()
            # Broadcast drawing event to other clients
            await manager.broadcast(data)
    except WebSocketDisconnect:
        manager.disconnect(websocket)
