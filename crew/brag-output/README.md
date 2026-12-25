# The video

`brag.mp4` is 25 seconds long, 1920x1080, with sound. `brag.jpg` is its poster, `share-copy.txt` a text to post with it.

Every picture of the app is the real app with its built-in demo team, filmed one frame at a time. Asha, Ben, Chen and Dia are invented.

## Credits

| Part | From | Licence |
|---|---|---|
| Music | "Happy Beats / Business Moves Vol. 12" by Sascha Ende, [ende.app](https://ende.app), trimmed and faded out | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| Paper, impact and click sounds | [Kenney](https://kenney.nl) | CC0 |
| Key sounds | unicae_games | CC0 |
| Fonts | Bricolage Grotesque, Instrument Sans, Martian Mono | OFL 1.1, texts in [THIRD-PARTY-NOTICES.txt](../THIRD-PARTY-NOTICES.txt) |
| Animation | [GSAP](https://gsap.com) 3.14, in `composition/assets/gsap.min.js` | [GSAP standard licence](https://gsap.com/standard-license) |

**When you post the video, keep the music credit.** It is on the last picture and in `share-copy.txt`. The MIT licence of this project does not cover the music.

## Change it

`composition/index.html` is the whole video. It needs [Hyperframes](https://www.npmjs.com/package/hyperframes) and ffmpeg:

```bash
cd composition
npx hyperframes check
npx hyperframes render --quality delivery --output ../brag.mp4
```
