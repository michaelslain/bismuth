// app/src/editor/mathCommands.ts
// The LaTeX commands `\` completion offers inside math. Pure data; mathEditing.test.ts renders
// every one through KaTeX, so a command listed here is one that typesets.

export type MathCommand = {
    /** The command without its backslash. */
    name: string
    /** What it looks like, shown beside the name. */
    glyph: string
    /** What picking it inserts, when that is more than the name: `|` marks the caret. */
    insert?: string
}

/** Symbols that stand alone: `name glyph` pairs. */
const SYMBOLS = `
alpha α beta β gamma γ delta δ epsilon ϵ varepsilon ε zeta ζ eta η theta θ vartheta ϑ iota ι kappa κ
lambda λ mu μ nu ν xi ξ pi π rho ρ sigma σ tau τ upsilon υ phi ϕ varphi φ chi χ psi ψ omega ω
Gamma Γ Delta Δ Theta Θ Lambda Λ Xi Ξ Pi Π Sigma Σ Phi Φ Psi Ψ Omega Ω
le ≤ ge ≥ leq ≤ geq ≥ ne ≠ neq ≠ approx ≈ equiv ≡ sim ∼ simeq ≃ cong ≅ propto ∝ ll ≪ gg ≫
in ∈ notin ∉ ni ∋ subset ⊂ subseteq ⊆ supset ⊃ supseteq ⊇ cup ∪ cap ∩ setminus ∖ emptyset ∅ varnothing ∅
forall ∀ exists ∃ nexists ∄ neg ¬ land ∧ lor ∨ implies ⟹ iff ⟺ therefore ∴ because ∵ mid ∣ parallel ∥ perp ⊥
to → gets ← mapsto ↦ rightarrow → leftarrow ← leftrightarrow ↔ Rightarrow ⇒ Leftarrow ⇐ Leftrightarrow ⇔
uparrow ↑ downarrow ↓ longrightarrow ⟶ hookrightarrow ↪
times × cdot ⋅ div ÷ pm ± mp ∓ ast ∗ star ⋆ circ ∘ bullet ∙ oplus ⊕ otimes ⊗ odot ⊙ wedge ∧ vee ∨
infty ∞ partial ∂ nabla ∇ ell ℓ hbar ℏ Re ℜ Im ℑ aleph ℵ angle ∠ top ⊤ bot ⊥ dagger † prime ′
ldots … cdots ⋯ vdots ⋮ ddots ⋱ dots …
langle ⟨ rangle ⟩ lfloor ⌊ rfloor ⌋ lceil ⌈ rceil ⌉ lVert ‖ rVert ‖ lvert ∣ rvert ∣
sin sin cos cos tan tan sec sec csc csc cot cot arcsin arcsin arccos arccos arctan arctan sinh sinh cosh cosh tanh tanh
log log ln ln exp exp det det dim dim ker ker gcd gcd deg deg arg arg Pr Pr
`

const symbols: MathCommand[] = SYMBOLS.trim()
    .split(/\s+/)
    .reduce<MathCommand[]>((out, word, i, all) => {
        if (i % 2 === 0) out.push({ name: word, glyph: all[i + 1]! })
        return out
    }, [])

/** Commands with places to fill in. The caret lands in the first; Tab walks the rest. */
const TEMPLATES: MathCommand[] = [
    { name: 'frac', glyph: 'a/b', insert: '\\frac{|}{}' },
    { name: 'dfrac', glyph: 'a/b', insert: '\\dfrac{|}{}' },
    { name: 'tfrac', glyph: 'a/b', insert: '\\tfrac{|}{}' },
    { name: 'binom', glyph: 'n choose k', insert: '\\binom{|}{}' },
    { name: 'sqrt', glyph: '√x', insert: '\\sqrt{|}' },
    { name: 'sum', glyph: '∑', insert: '\\sum_{|}^{}' },
    { name: 'prod', glyph: '∏', insert: '\\prod_{|}^{}' },
    { name: 'int', glyph: '∫', insert: '\\int_{|}^{}' },
    { name: 'iint', glyph: '∬', insert: '\\iint_{|}' },
    { name: 'oint', glyph: '∮', insert: '\\oint_{|}' },
    { name: 'bigcup', glyph: '⋃', insert: '\\bigcup_{|}^{}' },
    { name: 'bigcap', glyph: '⋂', insert: '\\bigcap_{|}^{}' },
    { name: 'lim', glyph: 'lim', insert: '\\lim_{|}' },
    { name: 'limsup', glyph: 'lim sup', insert: '\\limsup_{|}' },
    { name: 'liminf', glyph: 'lim inf', insert: '\\liminf_{|}' },
    { name: 'max', glyph: 'max', insert: '\\max_{|}' },
    { name: 'min', glyph: 'min', insert: '\\min_{|}' },
    { name: 'sup', glyph: 'sup', insert: '\\sup_{|}' },
    { name: 'inf', glyph: 'inf', insert: '\\inf_{|}' },
    { name: 'hat', glyph: 'x̂', insert: '\\hat{|}' },
    { name: 'widehat', glyph: 'x̂', insert: '\\widehat{|}' },
    { name: 'bar', glyph: 'x̄', insert: '\\bar{|}' },
    { name: 'overline', glyph: 'x̄', insert: '\\overline{|}' },
    { name: 'underline', glyph: 'x̲', insert: '\\underline{|}' },
    { name: 'tilde', glyph: 'x̃', insert: '\\tilde{|}' },
    { name: 'vec', glyph: 'x⃗', insert: '\\vec{|}' },
    { name: 'dot', glyph: 'ẋ', insert: '\\dot{|}' },
    { name: 'ddot', glyph: 'ẍ', insert: '\\ddot{|}' },
    { name: 'overset', glyph: 'a over b', insert: '\\overset{|}{}' },
    { name: 'underset', glyph: 'a under b', insert: '\\underset{|}{}' },
    { name: 'underbrace', glyph: '⏟', insert: '\\underbrace{|}_{}' },
    { name: 'overbrace', glyph: '⏞', insert: '\\overbrace{|}^{}' },
    { name: 'text', glyph: 'words', insert: '\\text{|}' },
    { name: 'mathbb', glyph: 'ℝ', insert: '\\mathbb{|}' },
    { name: 'mathbf', glyph: '𝐱', insert: '\\mathbf{|}' },
    { name: 'boldsymbol', glyph: '𝜷', insert: '\\boldsymbol{|}' },
    { name: 'mathcal', glyph: '𝒞', insert: '\\mathcal{|}' },
    { name: 'mathrm', glyph: 'x', insert: '\\mathrm{|}' },
    { name: 'operatorname', glyph: 'name', insert: '\\operatorname{|}' },
    { name: 'left(', glyph: '( )', insert: '\\left( | \\right)' },
    { name: 'left[', glyph: '[ ]', insert: '\\left[ | \\right]' },
    { name: 'left\\{', glyph: '{ }', insert: '\\left\\{ | \\right\\}' },
]

const ENVIRONMENTS: MathCommand[] = [
    { name: 'bmatrix', glyph: '[2×2]', insert: '\\begin{bmatrix} | & \\\\ & \\end{bmatrix}' },
    { name: 'pmatrix', glyph: '(2×2)', insert: '\\begin{pmatrix} | & \\\\ & \\end{pmatrix}' },
    { name: 'vmatrix', glyph: '|2×2|', insert: '\\begin{vmatrix} | & \\\\ & \\end{vmatrix}' },
    { name: 'cases', glyph: '{ …', insert: '\\begin{cases} | & \\\\ & \\end{cases}' },
    { name: 'aligned', glyph: 'a = b', insert: '\\begin{aligned} | &= \\\\ &= \\end{aligned}' },
]

/** Where the caret marker sits in an `insert`, and the text without it. */
export function splitInsert(cmd: MathCommand): { text: string; caret: number } {
    if (!cmd.insert) return { text: `\\${cmd.name}`, caret: cmd.name.length + 1 }
    const at = cmd.insert.indexOf('|')
    return { text: cmd.insert.slice(0, at) + cmd.insert.slice(at + 1), caret: at }
}

/** In the order they are offered when several match equally well. */
export const MATH_COMMANDS: MathCommand[] = [...TEMPLATES, ...symbols, ...ENVIRONMENTS]
