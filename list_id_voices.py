import edge_tts
import asyncio

async def test():
    voices = await edge_tts.list_voices()
    for v in voices:
        if 'id-ID' in v['Name']:
            print(v['Name'])

if __name__ == "__main__":
    asyncio.run(test())
