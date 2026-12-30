package store

func (e *CryptoStoreError) Error() string { return e.Message }

type ResetCryptoIdentityInput struct {
	AuthSub               string
	ExpectedFingerprint   string
	ExpectedBackupVersion int
	PublicIdentityJSON    string
	Fingerprint           string
	FingerprintPresent    bool
	KDF                   string
	KDFIterations         int
	Salt                  string
	Nonce                 string
	Ciphertext            string
	Now                   int64
}

type ResetCryptoIdentityResult struct {
	Status               string
	Identity             CryptoIdentity
	Backup               CryptoBackup
	DeletedWraps         int64
	CurrentFingerprint   *string
	CurrentBackupVersion *int
}

type InitialWrapsResult struct {
	Inserted  int
	Unchanged int
}

type RepairWrapResult struct {
	Status string
	Wrap   CryptoGroupWrap
}

type WrapCoverage struct {
	Complete     bool `json:"complete"`
	Present      int  `json:"present"`
	Required     int  `json:"required"`
	MissingCount int  `json:"missingCount"`
	StaleCount   int  `json:"staleCount"`
}

type ReservePreparedSendInput struct {
	AuthSub           string
	Route             string
	IdempotencyKey    string
	RequestHash       string
	ContentProtection string
	ContentEnvelope   string
	NotificationPath  *string
	Now               int64
	TTLSeconds        int
}

type ReservePreparedSendResult struct {
	Status   string
	Prepared PreparedSend
}

const preparedSendPurgeMaxBatchSize = 100
