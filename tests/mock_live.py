# ======================================================================
# MOCK Gemini Live WebSocket server — FOR PROTOCOL/INTEGRATION TESTING ONLY.
# It is NOT Google's server, NOT a real AI, and produces a sine tone, not a voice.
# It follows the documented message shapes (setup/setupComplete, realtimeInput,
# serverContent, toolCall/toolResponse, interrupted, sessionResumptionUpdate, goAway).
# ======================================================================
import asyncio, json, base64, math, struct, sys
import websockets

LOG = []
def log(*a):
    LOG.append(" ".join(str(x) for x in a))
    json.dump(LOG, open("/tmp/aura2test/mock_live_log.json", "w"), indent=0)

def tone(seconds, freq=440):
    n = int(24000 * seconds)
    return struct.pack("<%dh" % n, *[int(9000 * math.sin(2 * math.pi * freq * i / 24000)) for i in range(n)])

def audio_msgs(seconds):
    raw = tone(seconds)
    step = 4800  # 100 ms chunks
    for i in range(0, len(raw), step):
        yield {"serverContent": {"modelTurn": {"parts": [{"inlineData": {"mimeType": "audio/pcm;rate=24000", "data": base64.b64encode(raw[i:i+step]).decode()}}]}}}

CONN = {"n": 0}

async def handler(ws):
    CONN["n"] += 1
    cid = CONN["n"]
    path = ws.request.path
    log("CONNECT", cid, "token_present=" + str("access_token=auth_tokens%2FMOCK_EPHEMERAL_TOKEN" in path or "access_token=auth_tokens/MOCK_EPHEMERAL_TOKEN" in path))
    inbox = asyncio.Queue()
    audio_count = {"n": 0}

    async def reader():
        async for raw in ws:
            m = json.loads(raw)
            if "realtimeInput" in m and "audio" in m["realtimeInput"]:
                a = m["realtimeInput"]["audio"]
                if audio_count["n"] == 0:
                    pcm = base64.b64decode(a["data"])
                    log("FIRST_AUDIO mime=" + a["mimeType"] + " bytes=" + str(len(pcm)))
                audio_count["n"] += 1
                continue
            await inbox.put(m)
    rtask = asyncio.create_task(reader())

    async def send(o):
        await ws.send(json.dumps(o))

    async def speak(text, seconds=1.0, interrupt_after=None):
        words = text.split(" ")
        chunks = list(audio_msgs(seconds))
        for i, c in enumerate(chunks):
            await send(c)
            if i < len(words):
                await send({"serverContent": {"outputTranscription": {"text": (" " if i else "") + words[i]}}})
            await asyncio.sleep(0.03)
            if interrupt_after is not None and i == interrupt_after:
                await asyncio.sleep(0.25)
                await send({"serverContent": {"interrupted": True}})
                log("SENT_INTERRUPTED")
                return
        rest = " ".join(words[len(chunks):])
        if rest:
            await send({"serverContent": {"outputTranscription": {"text": " " + rest}}})
        await send({"serverContent": {"turnComplete": True}})

    async def user_said(text):
        await send({"serverContent": {"inputTranscription": {"text": text}}})

    async def tool(name, args, idn):
        await send({"toolCall": {"functionCalls": [{"id": idn, "name": name, "args": args}]}})
        while True:
            m = await asyncio.wait_for(inbox.get(), 10)
            if "toolResponse" in m:
                r = m["toolResponse"]["functionResponses"][0]
                log("TOOL", name, json.dumps(args), "->", json.dumps(r["response"])[:400])
                return r["response"]["result"]
            log("OTHER_DURING_TOOL", json.dumps(m)[:200])

    try:
        first = await asyncio.wait_for(inbox.get(), 5)
        setup = first.get("setup", {})
        log("SETUP", cid, "model=" + str(setup.get("model")), "voice=" + str(setup.get("generationConfig", {}).get("speechConfig", {}).get("voiceConfig", {}).get("prebuiltVoiceConfig", {}).get("voiceName")),
            "resume_handle=" + str(setup.get("sessionResumption", {}).get("handle")), "tools=" + str(len(setup.get("tools", [{}])[0].get("functionDeclarations", []))))
        await send({"setupComplete": {}})
        await send({"sessionResumptionUpdate": {"newHandle": "HANDLE-%d" % cid, "resumable": True}})

        if cid == 1:
            m = await asyncio.wait_for(inbox.get(), 5)
            log("CONTEXT_TEXT", json.dumps(m)[:600])
            await speak("Assalamu Alaikum Rafiq! Ki khujchhen aaj?", 1.0)
            # wait for ~1 s of streamed mic audio, then pretend the customer spoke
            for _ in range(100):
                if audio_count["n"] >= 20: break
                await asyncio.sleep(0.1)
            log("MIC_CHUNKS_SO_FAR", audio_count["n"])
            await user_said("ekta keyboard dekhan")
            r = await tool("search_products", {"query": "keyboard"}, "t1")
            r = await tool("open_product", {"product_id": 3}, "t2")
            await speak("KeyCraft Low-Profile Mech ta dekhun, dam 159 dollar. Typing er jonno khub smooth, tobe gaming er jonno ...", 3.0, interrupt_after=8)
            await asyncio.sleep(0.5)
            await user_said("cart e add koro")
            await tool("add_to_cart", {"product_id": 3, "quantity": 1}, "t3")
            await tool("apply_promo_code", {"code": "FAKE50"}, "t4")
            await tool("apply_promo_code", {"code": "SAVE10"}, "t5")
            await tool("get_cart", {}, "t6")
            await tool("place_order", {"confirmed": True}, "t7")      # must NOT place: no prior summary
            await tool("start_checkout", {}, "t8")
            await tool("fill_checkout_field", {"field": "address", "value": "4111 1111 1111 1111"}, "t9")  # card-like -> refused
            for f, v in [("name", "Rafiq Hasan"), ("email", "Rafiq@Gmail.com"), ("phone", "01712345678"), ("city", "Dhaka"), ("address", "House 12, Road 5, Dhanmondi")]:
                await tool("fill_checkout_field", {"field": f, "value": v}, "f-" + f)
            await tool("set_payment_method", {"method": "cod"}, "t10")
            await tool("remember_preference", {"first_name": "Rafiq", "preferred_language": "bn", "budget": "200 dollar", "interests": ["keyboard"]}, "t11")
            await tool("place_order", {"confirmed": False}, "t12")
            await speak("Total 162 dollar 25 cent. Order place korbo?", 1.0)
            await user_said("haan")
            await tool("place_order", {"confirmed": True}, "t13")
            await speak("Apnar order confirm hoyeche!", 0.8)
            # server asks client to reconnect (session limit simulation)
            await send({"goAway": {"timeLeft": "1s"}})
            log("SENT_GOAWAY")
            await asyncio.sleep(3)
        else:
            # resumed connection
            try:
                m = await asyncio.wait_for(inbox.get(), 4)
                log("RESUMED_FIRST_MSG", json.dumps(m)[:300])
            except asyncio.TimeoutError:
                log("RESUMED_NO_GREETING_SENT (good)")
            await user_said("dhonnobad, bye")
            await speak("Allah Hafez!", 0.6)
            await tool("end_call", {}, "t14")
            await asyncio.sleep(5)
    except Exception as e:
        log("ERROR", cid, repr(e))
    finally:
        log("MIC_CHUNKS_TOTAL", cid, audio_count["n"])
        rtask.cancel()

async def main():
    async with websockets.serve(handler, "127.0.0.1", 8098, max_size=2**24):
        await asyncio.Future()

asyncio.run(main())
