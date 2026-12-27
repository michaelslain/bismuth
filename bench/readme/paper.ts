// bench/readme/paper.ts — the book chapter in the picture vault, as a page Chrome prints to PDF.
export const PAPER_FILE = 'library/Grinding a Mirror.pdf'

const figure = `<svg viewBox="0 0 420 150" width="100%">
<g fill="none" stroke="#222" stroke-width="1.2">
<path d="M380 20 Q352 75 380 130" stroke-width="3"/>
${[32, 50, 100, 118].map(y => `<path d="M20 ${y}H${y === 50 || y === 100 ? 367.5 : 374}L130 75" />`).join('')}
<path d="M20 75H366" stroke-dasharray="4 4"/>
</g><circle cx="130" cy="75" r="3"/>
<g font-size="11" font-family="Georgia"><text x="122" y="66">F</text><text x="240" y="90">f</text><text x="386" y="78">mirror</text></g></svg>`

export const PAPER_HTML = `<!doctype html><meta charset="utf-8"><title>Grinding a Mirror</title><style>
@page { size: 6.4in 8.3in; margin: 0.8in 0.75in }
body { font: 11.5pt/1.5 Georgia, 'DejaVu Serif', 'Liberation Serif', serif; color: #1a1a1a; text-align: justify; hyphens: auto }
h1 { font-size: 21pt; font-weight: 400; text-align: left; margin: 0 0 2pt } h2 { font-size: 12.5pt; margin: 16pt 0 4pt; text-align: left }
.k { font-size: 9pt; letter-spacing: .14em; text-transform: uppercase; color: #666; margin-bottom: 22pt } p { margin: 0 0 8pt }
figure { margin: 14pt 0; page-break-inside: avoid } figcaption { font-size: 9pt; color: #555; text-align: center; margin-top: 4pt }
.eq { text-align: center; font-style: italic; font-size: 13pt; margin: 10pt 0 }
</style><body lang="en"><div class="k">Chapter three</div><h1>From sphere to parabola</h1><div class="k">E. Harrow</div>
<p>Two discs of glass, rubbed together with grit between them, wear toward the only shape that fits itself at every angle. That shape is a sphere, and it comes for free.</p>
<p>A sphere is not quite what a telescope wants. Light from its edge meets nearer the glass than light from its middle, so a star never closes to a point.</p>
<h2>How much glass is left to move</h2>
<p>The difference is smaller than it sounds. For a mirror of radius r and focal length f, the depth between the two curves is</p>
<div class="eq">&Delta;z = r<sup>4</sup> / 64 f<sup>3</sup></div>
<p>which for a 200 mm mirror of one metre focus is under two thousandths of a millimetre. No tool cuts that. It is polished away, a few strokes at a time, and measured after each spell.</p>
<figure>${figure}<figcaption>Figure 3.1. A parabola brings every ray to the same focus, F.</figcaption></figure>
<h2>Let the glass cool</h2>
<p>Polishing warms the surface, and warm glass swells. Test a mirror straight off the lap and you measure its temperature, not its shape. Leave it for an hour. Two are better.</p>
<p>Then set the lamp and the blade at the centre of curvature, and look.</p>
<h2>Reading the shadows</h2>
<p>A perfect sphere greys over all at once as the blade crosses the light. A parabola does not: it shows a soft ring, lit from one side, like a shallow dish seen at evening.</p>
<p>Work in zones. Mask all but one ring, find where that ring greys evenly, write down the reading, and move to the next. Five zones are enough for a mirror this size.</p>
<h2>When to stop</h2>
<p>Most mirrors are spoiled in the last ten minutes. When the readings fall inside the tolerance, stop, wash the glass and put the lap away. The sky will not show you the difference, and the next stroke might.</p>
</body>`
