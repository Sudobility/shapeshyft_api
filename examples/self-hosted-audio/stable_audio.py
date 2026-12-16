"""Run with uvicorn stable_audio:app in the stable-audio-3 Python environment."""
from io import BytesIO
from threading import Lock

import soundfile
from fastapi import FastAPI, Response
from pydantic import BaseModel, Field
from stable_audio_3 import StableAudioModel

app = FastAPI()
model = StableAudioModel.from_pretrained("small-sfx")
generation_lock = Lock()


class SoundRequest(BaseModel):
    prompt: str = Field(min_length=1)
    duration: float = Field(default=7, gt=0, le=120)


@app.post("/generate")
def generate(request: SoundRequest):
    with generation_lock:
        audio = model.generate(prompt=request.prompt, duration=request.duration)
        samples = audio[0].detach().float().cpu().numpy().T
    output = BytesIO()
    soundfile.write(output, samples, model.model_config["sample_rate"], format="WAV", subtype="PCM_16")
    return Response(output.getvalue(), media_type="audio/wav")
