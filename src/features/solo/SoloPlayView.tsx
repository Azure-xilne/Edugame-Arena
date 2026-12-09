import { resolveSoloGameAdapter, type SoloGameAdapterProps } from './adapters';

export type SoloPlayViewProps = SoloGameAdapterProps;

export function SoloPlayView(props: SoloPlayViewProps) {
  const adapter = resolveSoloGameAdapter(props.attempt.gameMode);
  const AdapterComponent = adapter.Component;
  return <AdapterComponent {...props} />;
}
