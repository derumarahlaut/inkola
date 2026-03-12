import asyncio
import edge_tts

async def main():
    communicate = edge_tts.Communicate("Halo, selamat datang di sistem text to speech", "en-US-JennyNeural")
    await communicate.save("test.mp3")

asyncio.run(main())