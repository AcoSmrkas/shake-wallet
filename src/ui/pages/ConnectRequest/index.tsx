import React, {ReactElement, useCallback, useState} from "react";
import {
  RegularView,
  RegularViewContent,
  RegularViewFooter,
  RegularViewHeader,
} from "@src/ui/components/RegularView";
import Button, {ButtonType} from "@src/ui/components/Button";
import ErrorMessage from "@src/ui/components/ErrorMessage";
import postMessage from "@src/util/postMessage";
import MessageTypes from "@src/util/messageTypes";
import "./connect-request.scss";

export type PendingConnect = {
  id: string;
  origin: string;
};

type Props = {
  request: PendingConnect;
  onDone: () => void;
};

export default function ConnectRequest(props: Props): ReactElement {
  const {request, onDone} = props;
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  const approve = useCallback(async () => {
    setLoading(true);
    setErrorMessage("");
    try {
      await postMessage({
        type: MessageTypes.APPROVE_CONNECT,
        payload: {id: request.id},
      });
      onDone();
    } catch (e: any) {
      setErrorMessage(e.message);
    }
    setLoading(false);
  }, [request.id, onDone]);

  const reject = useCallback(async () => {
    try {
      await postMessage({
        type: MessageTypes.REJECT_CONNECT,
        payload: {id: request.id},
      });
    } catch (e) {
      // Nothing to undo; the request is gone either way.
    }
    onDone();
  }, [request.id, onDone]);

  return (
    <RegularView className="connect-request">
      <RegularViewHeader>Connection Request</RegularViewHeader>
      <RegularViewContent>
        <div className="connect-request__origin">{request.origin}</div>
        <p>This site wants to connect to Shake Wallet. If you approve, it can:</p>
        <ul>
          <li>see your balance, receive address, names and pending transactions</li>
          <li>ask you to confirm transactions and message signatures</li>
        </ul>
        <small>
          It cannot move funds or sign anything without your confirmation. You
          can disconnect it later in Settings, Security.
        </small>
      </RegularViewContent>
      {errorMessage && <ErrorMessage>{errorMessage}</ErrorMessage>}
      <RegularViewFooter>
        <Button btnType={ButtonType.secondary} onClick={reject}>
          Reject
        </Button>
        <Button onClick={approve} disabled={loading} loading={loading}>
          Connect
        </Button>
      </RegularViewFooter>
    </RegularView>
  );
}
