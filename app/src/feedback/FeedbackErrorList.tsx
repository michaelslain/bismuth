// app/src/feedback/FeedbackErrorList.tsx — FeedbackErrorList.tsx is the ONLY importer of
// FeedbackErrorList.module.css. The saved errors a feedback report will carry, shown in full and in
// the exact text the developer's email prints (feedbackLogic.ts errorText), so what the person
// reads before sending is what is sent. One code block, newest first, scrolling past its cap.
import { type Component } from 'solid-js'
import CodeBlock from '../ui/CodeBlock'
import type { FeedbackError } from '../../../core/src/feedbackContract'
import { errorText } from './feedbackLogic'
import styles from './FeedbackErrorList.module.css'

export type FeedbackErrorListProps = {
    errors: FeedbackError[]
    class?: string
}

const FeedbackErrorList: Component<FeedbackErrorListProps> = props => (
    <CodeBlock
        class={`${styles.list} ${props.class ?? ''}`}
        tabindex={-1}
        aria-label="errors sent with this feedback"
        data-testid="feedback-error-list"
    >
        {props.errors.map(errorText).join('\n\n')}
    </CodeBlock>
)

export default FeedbackErrorList
