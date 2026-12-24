#!/usr/bin/env bash
# encode.sh <region> <wide|tall> <frames dir>: H.264 video, plus a still of its first frame.
# With a loopFade in the region file, the end dissolves into the start so the video can loop.
set -euo pipefail
cd "$(dirname "$0")"
region=$1; shape=$2; frames=$3; out="out/$region"; mkdir -p "$out"
read -r fps secs fade < <(node -p "const r=require('./regions/$region.json');[r.fps,r.seconds,r.loopFade].join(' ')")
to="scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v]"
if [ "$fade" = 0 ]; then loop="[0]$to"   # plays once and stops on its last frame
else loop="[0]split=3[a][b][c];[a]trim=$fade:$(node -p "$secs-$fade"),setpts=PTS-STARTPTS[body];[b]trim=start=$(node -p "$secs-$fade"),setpts=PTS-STARTPTS[tail];[c]trim=0:$fade,setpts=PTS-STARTPTS[head];[tail][head]xfade=transition=fade:duration=$(node -p "$fade-1/$fps"):offset=0[join];[body][join]concat=n=2,$to"; fi
tags=(-color_primaries bt709 -color_trc bt709 -colorspace bt709 -color_range tv -movflags +faststart -an)
src=(-framerate "$fps" -i "$frames/%05d.jpg" -filter_complex "$loop" -map '[v]')
ffmpeg -y -loglevel error "${src[@]}" -c:v libx264 -preset slower -crf "${H264_CRF:-27}" -profile:v high -g 9999 "${tags[@]}" "$out/$shape.h264.mp4"
ffmpeg -y -loglevel error -i "$out/$shape.h264.mp4" -frames:v 1 -q:v 3 "$out/$shape.jpg"
ls -lh "$out/$shape.h264.mp4" "$out/$shape.jpg"
