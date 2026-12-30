import { createRoot } from 'react-dom/client'
import { LazyMotion, domAnimation, MotionConfig } from 'framer-motion'
import Friends from '@/app/(player)/friends/page'
import {BottomNav} from '@/components/navigation/BottomNav'
createRoot(document.getElementById('app')).render(<LazyMotion features={domAnimation}>
 <MotionConfig reducedMotion="always"><Friends/><BottomNav/></MotionConfig>
</LazyMotion>)
