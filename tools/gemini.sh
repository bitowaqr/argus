#!/bin/bash
# Usage: ./gemini.sh <image_path> <prompt> [model]
# Example: ./gemini.sh /tmp/screenshot.png "What is on this screen?" gemini-3-flash-preview

IMAGE_PATH="$1"
PROMPT="$2"
MODEL="${3:-gemini-3-flash-preview}"
GEMINI_API_KEY="${GEMINI_API_KEY:?Set GEMINI_API_KEY env var}"

if [ -z "$IMAGE_PATH" ] || [ -z "$PROMPT" ]; then
    echo "Usage: $0 <image_path> <prompt> [model]"
    exit 1
fi

MIME_TYPE=$(file -b --mime-type "$IMAGE_PATH")
IMG_BASE64=$(base64 -i "$IMAGE_PATH")

python3 -c "
import json, sys
data = {'contents': [{'parts': [
    {'inline_data': {'mime_type': '$MIME_TYPE', 'data': sys.stdin.read().strip()}},
    {'text': $(python3 -c "import json; print(json.dumps('''$PROMPT'''))")}
]}]}
json.dump(data, open('/tmp/gemini_req.json', 'w'))
" <<< "$IMG_BASE64"

curl -s "https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent" \
  -H "x-goog-api-key: $GEMINI_API_KEY" \
  -H 'Content-Type: application/json' \
  -X POST -d @/tmp/gemini_req.json | python3 -c "
import json, sys
r = json.load(sys.stdin)
if 'error' in r:
    print('ERROR:', r['error']['message'])
else:
    print(r['candidates'][0]['content']['parts'][0]['text'])
    print('---TOKENS---')
    for d in r.get('usageMetadata', {}).get('promptTokensDetails', []):
        print(f\"{d['modality']}: {d['tokenCount']}\")
    print(f\"Output: {r.get('usageMetadata', {}).get('candidatesTokenCount', '?')}\")
    print(f\"Total: {r.get('usageMetadata', {}).get('totalTokenCount', '?')}\")
"
